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
