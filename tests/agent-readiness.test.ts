import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server/app';
import { SITEMAP_PATHS } from '../src/lib/sitemap';
import { renderMarkdownPage, resolveMarkdownPath, wantsMarkdown } from '../src/server/markdown';
import type { Platform } from '../src/platform/types';

function fakePlatform(): Platform {
  return {
    env: {},
    clientIp: () => '203.0.113.1',
    budget: async () => true as any,
    blobs: {
      put: async () => {},
      beginMultipart: async () => {},
      putPart: async () => {},
      completeMultipart: async () => {},
      get: async () => null,
      delete: async () => {},
    },
    realtime: async () => new Response('Not found', { status: 404 }),
    waitUntil: () => {},
  };
}

const htmlRender = async (request: Request) => {
  const path = new URL(request.url).pathname;
  if (path === '/' || path === '/cs/' || path === '/security') {
    return new Response('<!doctype html><html><body>ok</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  return new Response('<!doctype html><html><body>not found</body></html>', {
    status: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
};

test('wantsMarkdown honours Accept media type weights without hijacking browser defaults', () => {
  assert.equal(wantsMarkdown(new Request('https://encrypt.click/', { headers: { Accept: 'text/markdown' } })), true);
  assert.equal(wantsMarkdown(new Request('https://encrypt.click/', { headers: { Accept: 'text/markdown, text/html;q=0.9' } })), true);
  assert.equal(wantsMarkdown(new Request('https://encrypt.click/', { headers: { Accept: 'text/html, text/markdown;q=0.9' } })), false);
  assert.equal(wantsMarkdown(new Request('https://encrypt.click/', { headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } })), false);
  assert.equal(wantsMarkdown(new Request('https://encrypt.click/', { headers: { Accept: '*/*' } })), false);
});

test('resolveMarkdownPath maps .md equivalents for all public sitemap pages', () => {
  assert.equal(resolveMarkdownPath('/index.md'), '/');
  assert.equal(resolveMarkdownPath('/security.md'), '/security');
  assert.equal(resolveMarkdownPath('/tools/time-capsule.md'), '/tools/time-capsule');
  assert.equal(resolveMarkdownPath('/missing.md'), null);
});

test('every sitemap path renders valid Markdown with YAML frontmatter', () => {
  for (const path of SITEMAP_PATHS) {
    const md = renderMarkdownPage(path, 'https://encrypt.click', 'en');
    assert.ok(md, `missing markdown renderer for ${path}`);
    assert.match(md, /^---\ntitle: ".+"\ndescription: ".+"\nurl: "https:\/\/encrypt\.click\/.*"\nlang: "en"\n---\n\n# /);
  }
});

test('createApp negotiates Markdown, Vary, Link headers, /privacy redirect, and Markdown 404s', async () => {
  const app = createApp(fakePlatform());

  const mdHome = await app.fetch(new Request('https://encrypt.click/', { headers: { Accept: 'text/markdown' } }), htmlRender);
  assert.equal(mdHome.status, 200);
  assert.equal(mdHome.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
  assert.match(mdHome.headers.get('Vary') ?? '', /\bAccept\b/);
  assert.match(mdHome.headers.get('Link') ?? '', /rel="sitemap"/);
  assert.match(mdHome.headers.get('Link') ?? '', /rel="describedby"/);
  assert.match(await mdHome.text(), /^---\ntitle:/);

  const mdFile = await app.fetch(new Request('https://encrypt.click/security.md'), htmlRender);
  assert.equal(mdFile.status, 200);
  assert.equal(mdFile.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
  assert.match(await mdFile.text(), /# Security & privacy/);

  const htmlHome = await app.fetch(new Request('https://encrypt.click/', { headers: { Accept: 'text/html' } }), htmlRender);
  assert.equal(htmlHome.status, 200);
  assert.equal(htmlHome.headers.get('Content-Type'), 'text/html; charset=utf-8');
  assert.match(htmlHome.headers.get('Vary') ?? '', /\bAccept\b/);
  assert.match(htmlHome.headers.get('Link') ?? '', /rel="alternate"; type="text\/markdown"/);

  const md404 = await app.fetch(new Request('https://encrypt.click/no-such-page', { headers: { Accept: 'text/markdown' } }), htmlRender);
  assert.equal(md404.status, 404);
  assert.equal(md404.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
  const body404 = await md404.text();
  assert.ok(body404.length >= 20);
  assert.match(body404, /llms\.txt/);

  const privacy = await app.fetch(new Request('https://encrypt.click/privacy'), htmlRender);
  assert.equal(privacy.status, 301);
  assert.equal(privacy.headers.get('Location'), 'https://encrypt.click/security');
});

test('a missing page answers 404 in the visitor\'s language', async () => {
  const seen: string[] = [];
  const render = async (request: Request) => {
    const { pathname } = new URL(request.url);
    seen.push(pathname);
    const cs = pathname === '/cs/404/';
    return new Response(cs ? '<h1>chybí</h1>' : '<h1>missing</h1>', { status: cs ? 200 : 404, headers: { 'Content-Type': 'text/html' } });
  };
  const open = (language: string) => createApp(fakePlatform()).fetch(new Request('https://encrypt.click/nope', { headers: { Accept: 'text/html', 'Accept-Language': language } }), render);
  const czech = await open('cs');
  assert.equal(czech.status, 404);
  assert.match(await czech.text(), /chybí/);
  assert.deepEqual(seen, ['/cs/nope', '/cs/404/']);
  const english = await open('en');
  assert.equal(english.status, 404);
  assert.match(await english.text(), /missing/);
});

test('no spelling of a guarded path reaches the renderer without the guards', async () => {
  const layered = (layers: number) => `/%${'25'.repeat(layers - 1)}61pi/turn`;
  const guarded = ['/api/turn', '/api/send/upload', '/api/send/fetch', '/api/shorten', '/api/drand/chains', '/upload', '/dl/x', '/status', '/parties/main/x'];
  const paths = [
    ...guarded.flatMap(path => [`/cs${path}`, `/en${path}`, `/CS${path}`, `/cs/de${path}`, `/cs/${path}`, `/%63s${path}`]),
    '/cs%5Capi/turn', '/%5Capi/turn', '/cs/a%09pi/turn', '/cs/x/%252e%252e/api/turn', '/x/%252e%252e/api/turn',
    '/cs/api/turn/', '/cs/api/turn.html', '/API/turn', ...[1, 2, 9, 10, 11, 12, 20].flatMap(n => [layered(n), `/cs${layered(n)}`]),
  ];
  for (const path of paths) {
    for (const init of ([
      { method: 'POST', body: 'x', headers: { 'Sec-Fetch-Site': 'cross-site' } },
      { headers: { Accept: 'application/json', 'Sec-Fetch-Site': 'cross-site' } },
      { headers: { Accept: '*/*', 'Sec-Fetch-Site': 'cross-site' } },
    ] as RequestInit[])) {
      let rendered = false;
      const response = await createApp(fakePlatform()).fetch(new Request(`https://encrypt.click${path}`, init), async () => {
        rendered = true;
        return new Response('endpoint');
      });
      assert.equal(rendered, false, path);
      assert.ok([400, 403, 404].includes(response.status), `${path} ${response.status}`);
    }
  }
});

test('language-prefixed pages still redirect and render', async () => {
  const app = createApp(fakePlatform());
  const moved = await app.fetch(new Request('https://encrypt.click/cs/security', { headers: { Accept: 'text/html' } }), htmlRender);
  assert.equal(moved.headers.get('Location'), 'https://encrypt.click/security');
  let seen = '';
  await app.fetch(new Request('https://encrypt.click/cs/security', { headers: { Accept: 'application/json' } }), async request => {
    seen = new URL(request.url).pathname;
    return new Response('ok');
  });
  assert.equal(seen, '/cs/security');
});

test('a room path cannot add values to the Link header', async () => {
  const render = async () => new Response('<h1>room</h1>', { headers: { 'Content-Type': 'text/html' } });
  const link = async (path: string) => (await createApp(fakePlatform()).fetch(new Request(`https://encrypt.click${path}`, { headers: { Accept: 'text/html' } }), render)).headers.get('Link');
  const site = '</sitemap.xml>; rel="sitemap", </llms.txt>; rel="describedby"';
  assert.equal(await link('/chat/x%3E;%20rel=%22next%22,%20%3Cy'), site);
  assert.equal(await link('/whiteboard/%253E;rel=preload'), site);
  assert.equal(await link('/chat'), `${site}, </chat.md>; rel="alternate"; type="text/markdown"`);
  assert.equal(await link('/security/'), `${site}, </security.md>; rel="alternate"; type="text/markdown"`);
});

test('a rendered page that is answered with another one is cancelled', async () => {
  const open = async (path: string, headers: Record<string, string>, type = 'text/html') => {
    const left = new Set<string>();
    const render = async (request: Request) => {
      const { pathname } = new URL(request.url);
      left.add(pathname);
      const body = new ReadableStream<Uint8Array>({
        pull(controller) { controller.enqueue(new TextEncoder().encode('<h1>missing</h1>')); controller.close(); left.delete(pathname); },
        cancel() { left.delete(pathname); },
      }, { highWaterMark: 0 });
      return new Response(body, { status: 404, headers: { 'Content-Type': pathname === '/cs/404/' ? type : 'text/html' } });
    };
    const response = await createApp(fakePlatform()).fetch(new Request(`https://encrypt.click${path}`, { headers }), render);
    assert.equal(response.status, 404);
    await response.text();
    return [...left];
  };
  assert.deepEqual(await open('/404', { Accept: 'text/markdown' }), []);
  assert.deepEqual(await open('/nope', { Accept: 'text/html', 'Accept-Language': 'cs' }), []);
  assert.deepEqual(await open('/nope', { Accept: 'text/html', 'Accept-Language': 'cs' }, 'text/plain'), []);
});
