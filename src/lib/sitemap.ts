import { siteOrigin } from './siteBrand';
import { tools } from './tools';

export const SITEMAP_PATHS = [
  '/',
  '/share',
  '/keys',
  '/u',
  '/install',
  '/security',
  '/about',
  '/changelog',
  '/licenses',
  '/chat',
  '/whiteboard',
  '/app',
  ...tools.map((tool) => `/tools/${tool.slug}`),
] as const;

function absolute(origin: string, path: string): string {
  return new URL(path, `${origin}/`).href;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function defaultLastmod(): string | undefined {
  return typeof __APP_DATE__ === 'string' && __APP_DATE__ ? __APP_DATE__ : undefined;
}

export function buildSitemapXml(origin = siteOrigin(), lastmod = defaultLastmod()): string {
  const base = origin.replace(/\/$/, '');
  const lastmodTag = lastmod ? `\n    <lastmod>${escapeXml(lastmod)}</lastmod>` : '';
  const urls = SITEMAP_PATHS.map((path) => `  <url>\n    <loc>${escapeXml(absolute(base, path))}</loc>${lastmodTag}\n  </url>`);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
}
