import { localeFromCookie, localeInPath, localeResponse, localizedRequest, pickLocale, varyByLanguage, withoutLanguage } from '../lib/locale';
import { MAX_TRANSFER_BYTES, clientPrefix, routingPath } from '../lib/httpLimits';
import { applySiteBrand } from '../lib/siteBrand';
import { PASS_HEADER, RELAY_DAILY_BYTES_PER_CLIENT, browserFetch, verifyPass, type Charge } from '../lib/uploadPass';
import type { Platform } from '../platform/types';
import { clientNetwork } from './budget';
import { pageLinkHeader, renderMarkdownNotFound, renderMarkdownPage, resolveMarkdownPath, wantsMarkdown } from './markdown';
import { handleStatus } from './status';
import { UPLOAD_SCOPE, challengeResponse, challengeSecret, handleUploadRoute } from './upload';

// Per client, for everyone together, and how many times the latter clients that hardly used the route may still take it to.
// That last factor stays low where a request costs money or stores something.
const LAST_CEILING = 10;
const LIMITS: Record<string, [number, number, number?]> = {
  '/api/send/upload': [10, 60, 3], '/api/send/fetch': [30, 120, 3],
  '/api/turn': [12, 120, 3], '/api/shorten': [20, 120, 3], '/api/drand': [120, 1200], '/parties': [60, 600],
  '/upload': [20, 120], '/upload/status': [30, 1200], '/upload/challenge': [10, 600], '/upload/pass': [10, 600], '/upload/confirm': [20, 120],
  '/dl': [120, 1_000_000], '/status': [30, 600],
};

const SHARE_TARGET = /^\/share-target\/?$/i;
// Set by the relay endpoint on a refusal that took no byte of the body.
const RELAY_UNREAD_HEADER = 'X-Relay-Unread';
const enc = new TextEncoder();
const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('');

// Browsers mark cross-site requests; other sites cannot drive visitors' browsers through these relays.
function crossSite(request: Request): boolean {
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = request.headers.get('Origin');
  return Boolean(origin && origin !== new URL(request.url).origin);
}

function ensureHtmlCharset(response: Response): Response {
  const type = response.headers.get('Content-Type') ?? '';
  if (!type.includes('text/html') || /charset=/i.test(type)) return response;
  const headers = new Headers(response.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

type RelayCharge = { client: string; bytes: number; at: number };

const BASELINE_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

// Routes that never reach Astro skip its middleware and the static _headers file, so they get the baseline here.
// Headers the response already set win; the body stream is passed through untouched.
function hardened(response: Response): Response {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(BASELINE_HEADERS)) if (!headers.has(name)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function routeOf(path: string): string | null {
  const lower = path.toLowerCase();
  if (lower.startsWith('/parties/')) return '/parties';
  if (lower.startsWith('/dl/')) return '/dl';
  if (lower === '/status') return path === '/status' ? '/status' : '';
  if (lower.startsWith('/api/drand/')) return path.startsWith('/api/drand/') ? '/api/drand' : '';
  if (lower === '/upload' || lower.startsWith('/upload/')) {
    if (lower === '/upload/status') return '/upload/status';
    if (lower === '/upload/challenge') return '/upload/challenge';
    if (lower === '/upload/pass') return '/upload/pass';
    if (lower === '/upload/confirm') return '/upload/confirm';
    return '/upload';
  }
  if (lower.startsWith('/api/')) return path;
  return null;
}

export function createApp(platform: Platform) {
  const env = platform.env;

  const prefixOf = (request: Request) => clientPrefix(platform.clientIp(request) || 'local');

  async function clientKey(scope: string, prefix: string): Promise<string> {
    const data = enc.encode(`${scope}:${prefix}`);
    // A dedicated pepper, or one derived from the grant secret under its own label so the two HMAC uses never share a key.
    const secret = env.RATE_LIMIT_SECRET || (env.ROOM_TURN_SECRET ? `rate-limit:${env.ROOM_TURN_SECRET}` : '');
    if (!secret) return hex(await crypto.subtle.digest('SHA-256', data));
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', key, data));
  }

  async function withinBudget(route: string, request: Request): Promise<Response | null> {
    if (!LIMITS[route]) return new Response('Not found', { status: 404 });
    const [limit, globalLimit, factor = LAST_CEILING] = LIMITS[route];
    try {
      const minute = Math.floor(Date.now() / 60_000);
      const prefix = prefixOf(request);
      const [key, network] = await Promise.all([clientKey(String(minute), prefix), clientKey(`network:${minute}`, clientNetwork(prefix))]);
      const ok = await platform.budget<boolean>(route, { op: 'rate', key, network, limit, globalLimit, ceiling: globalLimit * factor });
      if (!ok) return new Response('Too many requests', { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
    } catch {
      // Prefer availability when the Durable Object rate gate blips; hard refusals still come from reserve/challenge.
      return null;
    }
    return null;
  }

  async function relayAllowance(request: Request): Promise<Response | RelayCharge> {
    const bytes = Number(request.headers.get('Content-Length'));
    if (!request.headers.get('Content-Length') || !Number.isSafeInteger(bytes) || bytes <= 0) return new Response('Length required', { status: 411 });
    if (bytes > MAX_TRANSFER_BYTES) return new Response('Payload too large', { status: 413 });
    try {
      const prefix = prefixOf(request);
      const pass = await verifyPass(request.headers.get(PASS_HEADER), challengeSecret(env) || undefined, prefix);
      const at = Date.now();
      const client = await clientKey(`relay:${new Date(at).toISOString().slice(0, 10)}`, prefix);
      // Charged in the upload scope, so a pass spends the same allowance here as on /upload.
      const result = await platform.budget<Charge>(UPLOAD_SCOPE, {
        op: 'relay', client, bytes, browser: browserFetch(request.headers, ['same-origin']), pass, dailyCap: RELAY_DAILY_BYTES_PER_CLIENT,
      });
      if (result === 'ok') return { client, bytes, at };
      if (result === 'challenge') return challengeResponse(env);
      return Response.json({ error: 'Too many uploads' }, { status: 429, headers: { 'Retry-After': String(Math.ceil((86_400_000 - (Date.now() % 86_400_000)) / 1000)), 'Cache-Control': 'no-store' } });
    } catch { return new Response('Security budget unavailable', { status: 503 }); }
  }

  async function settleRelay(charge: RelayCharge, response: Response): Promise<Response> {
    const unread = response.headers.get(RELAY_UNREAD_HEADER);
    if (unread === null) return response;
    if (response.status === 503 && unread === '1') await platform.budget(UPLOAD_SCOPE, { op: 'relay-refund', ...charge }).catch(() => {});
    const headers = new Headers(response.headers);
    headers.delete(RELAY_UNREAD_HEADER);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }

  return {
    async fetch(request: Request, render: (request: Request) => Promise<Response>): Promise<Response> {
      const url = new URL(request.url);
      if (url.hostname.startsWith('www.')) {
        url.hostname = url.hostname.slice(4);
        return new Response(null, {
          status: 301,
          headers: { Location: url.href, 'Cache-Control': 'public, max-age=3600' },
        });
      }
      const path = routingPath(url.pathname);
      if (path === null) return hardened(new Response('Bad request', { status: 400 }));
      if (path === '/healthz') return hardened(Response.json({ status: 'ok' }));
      // The service worker answers the share sheet on the device; if it is not running yet, the body is dropped unread.
      if (SHARE_TARGET.test(path)) return hardened(new Response(null, { status: 303, headers: { Location: new URL('/app?tab=files', request.url).href } }));
      const route = routeOf(path);
      if (route !== null) {
        if (crossSite(request)) return hardened(new Response('Forbidden', { status: 403 }));
        const refused = await withinBudget(route, request);
        if (refused) return hardened(refused);
        if (route === '/parties') return platform.realtime(request);
        if (route === '/status') return hardened(await handleStatus(request, platform));
        if (route === '/api/send/upload' && request.method === 'POST') {
          const charge = await relayAllowance(request);
          if (charge instanceof Response) return hardened(charge);
          const answer = render;
          render = async relayed => settleRelay(charge, await answer(relayed));
        }
        const handled = await handleUploadRoute(request, path, platform);
        if (handled) return hardened(handled);
      }
      // Astro falls back from a language prefix to the unprefixed route, so a guarded route must not answer under one.
      const unprefixed = withoutLanguage(path);
      if (unprefixed !== path && routeOf(unprefixed) !== null) return hardened(new Response('Not found', { status: 404 }));
      const redirected = localeResponse(request);
      if (redirected) return redirected;

      if ((request.method === 'GET' || request.method === 'HEAD') && (path === '/privacy' || path === '/privacy/')) {
        return hardened(new Response(null, {
          status: 301,
          headers: { Location: new URL('/security', url).href, 'Cache-Control': 'public, max-age=3600' },
        }));
      }

      const mdTarget = (request.method === 'GET' || request.method === 'HEAD') ? resolveMarkdownPath(path) : null;
      const preferMarkdown = mdTarget !== null || (!/\.[a-z0-9]+$/i.test(path) && wantsMarkdown(request));
      if (preferMarkdown) {
        const locale = localeFromCookie(request.headers.get('Cookie')) ?? pickLocale(request.headers.get('Accept-Language'));
        const markdown = renderMarkdownPage(mdTarget ?? path, url.origin, locale);
        if (markdown !== null) {
          return hardened(new Response(request.method === 'HEAD' ? null : markdown, {
            status: 200,
            headers: {
              'Content-Type': 'text/markdown; charset=utf-8',
              Vary: 'Accept-Language, Cookie, Accept',
              'Cache-Control': 'private, no-store',
              Link: pageLinkHeader(mdTarget ?? path),
            },
          }));
        }
        if (mdTarget === null) {
          const localized = localizedRequest(request);
          const response = await render(localized ?? request);
          if (response.status !== 404) {
            return ensureHtmlCharset(await applySiteBrand(response));
          }
          await response.body?.cancel().catch(() => {});
        }
        return hardened(new Response(request.method === 'HEAD' ? null : renderMarkdownNotFound(url.origin, locale, path), {
          status: 404,
          headers: {
            'Content-Type': 'text/markdown; charset=utf-8',
            Vary: 'Accept-Language, Cookie, Accept',
            'Cache-Control': 'no-store',
            Link: '</sitemap.xml>; rel="sitemap", </llms.txt>; rel="describedby"',
          },
        }));
      }

      const localized = localizedRequest(request);
      let response = await render(localized ?? request);
      if (localized && response.status === 404) {
        const missing = new URL(localized.url);
        missing.pathname = `/${localeInPath(missing.pathname)}/404/`;
        const page = await render(new Request(missing, localized));
        const usable = (page.headers.get('Content-Type') ?? '').includes('text/html');
        await (usable ? response : page).body?.cancel().catch(() => {});
        if (usable) response = new Response(page.body, { status: 404, headers: page.headers });
      }
      if (varyByLanguage(request)) {
        const headers = new Headers(response.headers);
        const location = headers.get('Location');
        if (localized && location) {
          const prefix = `/${localeInPath(new URL(localized.url).pathname)}`;
          const target = new URL(location, request.url);
          if (target.origin === new URL(request.url).origin && (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`))) {
            target.pathname = target.pathname.slice(prefix.length) || '/';
            headers.set('Location', target.href);
          }
        }
        headers.set('Vary', 'Accept-Language, Cookie, Accept');
        headers.set('Cache-Control', 'private, no-store');
        if (response.status === 200 && (headers.get('Content-Type') ?? '').includes('text/html') && !headers.has('Link')) {
          headers.set('Link', pageLinkHeader(path));
        }
        return ensureHtmlCharset(await applySiteBrand(new Response(response.body, { status: response.status, statusText: response.statusText, headers })));
      }
      return ensureHtmlCharset(await applySiteBrand(response, path));
    },

    async guardRealtime(request: Request): Promise<Response | null> {
      const path = routingPath(new URL(request.url).pathname);
      if (path === null || routeOf(path) !== '/parties') return new Response('Not found', { status: 404 });
      if (crossSite(request)) return new Response('Forbidden', { status: 403 });
      return withinBudget('/parties', request);
    },
  };
}
