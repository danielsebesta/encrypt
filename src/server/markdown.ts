import { getTranslations, t, type Locale } from '../lib/i18n';
import { REPO_URL } from '../lib/repo';
import { isWhitelabeled, siteContact, siteHello, siteName } from '../lib/siteBrand';
import { SITEMAP_PATHS } from '../lib/sitemap';
import { linkedParts } from '../lib/aboutLinks';
import { CHANGELOG, formatChangeDate } from '../lib/changelog';
import { tools } from '../lib/tools';

const KNOWN_PATHS = new Set<string>(SITEMAP_PATHS);
const MARKDOWN_TYPES = new Set(['text/markdown', 'text/x-markdown']);
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);

function normalizePagePath(pathname: string): string {
  if (pathname === '/') return '/';
  return pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

function markdownAlternatePath(cleanPath: string): string {
  const normalized = normalizePagePath(cleanPath);
  return normalized === '/' ? '/index.md' : `${normalized}.md`;
}

export function pageLinkHeader(cleanPath: string): string {
  const site = '</sitemap.xml>; rel="sitemap", </llms.txt>; rel="describedby"';
  // Room paths are chosen by whoever wrote the link and would reach the header decoded.
  if (!KNOWN_PATHS.has(normalizePagePath(cleanPath))) return site;
  return `${site}, <${markdownAlternatePath(cleanPath)}>; rel="alternate"; type="text/markdown"`;
}

export function resolveMarkdownPath(pathname: string): string | null {
  if (!pathname.endsWith('.md')) return null;
  if (pathname === '/index.md') return '/';
  const stem = pathname.slice(0, -3);
  if (!stem || !KNOWN_PATHS.has(stem)) return null;
  return stem;
}

export function wantsMarkdown(request: Request): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const accept = request.headers.get('Accept');
  if (!accept) return false;

  let mdQ = 0;
  let htmlQ = 0;
  for (const rawPart of accept.split(',')) {
    const [rawType, ...params] = rawPart.trim().toLowerCase().split(';');
    const type = rawType.trim();
    if (!type) continue;
    let q = 1;
    for (const param of params) {
      const trimmed = param.trim();
      if (trimmed.startsWith('q=')) {
        const parsed = Number(trimmed.slice(2));
        q = Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : 0;
      }
    }
    if (MARKDOWN_TYPES.has(type)) mdQ = Math.max(mdQ, q);
    else if (HTML_TYPES.has(type)) htmlQ = Math.max(htmlQ, q);
  }
  return mdQ > 0 && mdQ >= htmlQ;
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function frontmatter(title: string, description: string, url: string, locale: Locale, status?: number): string {
  const lines = [
    '---',
    `title: ${yamlString(title)}`,
    `description: ${yamlString(description)}`,
    `url: ${yamlString(url)}`,
    `lang: ${yamlString(locale)}`,
  ];
  if (status !== undefined) lines.push(`status: ${status}`);
  lines.push('---');
  return lines.join('\n');
}

function aboutSections(dict: Record<string, string>, prefix: string): string[] {
  const out: string[] = [];
  for (let n = 1; dict[`${prefix}.about.${n}`]; n++) {
    const heading = dict[`${prefix}.about.${n}.title`];
    if (heading) out.push(`### ${heading}`);
    out.push(dict[`${prefix}.about.${n}`]);
  }
  return out;
}

function formatLicensesBody(dict: Record<string, string>, bodyKey: string, origin: string): string {
  const base = origin.replace(/\/$/, '');
  const links: Record<string, [string, string]> = {
    license: ['licenses.link.license', 'https://github.com/tabler/tabler-icons/blob/main/LICENSE'],
    source: ['licenses.link.source', 'https://github.com/tabler/tabler-icons'],
    fontsSans: ['licenses.link.fontsSans', 'https://github.com/joshpuckett/allo'],
    fontsMono: ['licenses.link.fontsMono', 'https://github.com/eigilnikolajsen/commit-mono'],
    oflSans: ['licenses.link.oflSans', `${base}/fonts/OFL-allo.txt`],
    oflMono: ['licenses.link.oflMono', `${base}/fonts/OFL-commit-mono.txt`],
    fontsApp: ['licenses.link.fontsApp', 'https://github.com/googlefonts/roboto-flex'],
    oflApp: ['licenses.link.oflApp', `${base}/fonts/OFL-roboto-flex.txt`],
    repo: ['licenses.link.repo', REPO_URL],
  };
  return t(dict, bodyKey).replace(/\{([a-zA-Z]+)\}/g, (raw, name: string) => {
    const entry = links[name];
    return entry ? `[${t(dict, entry[0])}](${entry[1]})` : raw;
  });
}

export function renderMarkdownPage(pathname: string, origin: string, locale: Locale): string | null {
  const cleanPath = normalizePagePath(pathname);
  if (!KNOWN_PATHS.has(cleanPath)) return null;

  const base = origin.replace(/\/$/, '');
  const url = `${base}${cleanPath === '/' ? '/' : cleanPath}`;
  const dict = getTranslations(locale);
  const brand = siteName();
  const hello = siteHello();
  const securityEmail = siteContact();

  if (cleanPath === '/') {
    const title = t(dict, 'meta.defaultTitle');
    const description = t(dict, 'meta.defaultDescription');
    const lines = [
      frontmatter(title, description, url, locale),
      '',
      `# ${brand}`,
      '',
      t(dict, 'home.hero.title'),
      '',
      t(dict, 'landing.hero.subtitle'),
      '',
      ...[1, 2, 3, 4, 5].map((n) => `- ${t(dict, `home.hero.point.${n}`)}`),
      `- AES-256-GCM, ECDH P-256, ML-KEM-768, Ed25519, ML-DSA, Argon2id, HKDF, drand`,
      '',
      `## ${t(dict, 'home.features.title')}`,
      '',
      ...([['share', '/share'], ['chat', '/chat'], ['board', '/whiteboard']] as const).flatMap(([id, href]) => [
        `- [${t(dict, `home.features.${id}.title`)}](${base}${href}): ${t(dict, `home.features.${id}.text`)}`,
        ...[1, 2, 3].map((n) => `  - ${t(dict, `home.features.${id}.${n}`)}`),
      ]),
      `- [${t(dict, 'home.footer.decrypt')}](${base}/u)`,
      `- [${t(dict, 'home.footer.keys')}](${base}/keys)`,
      `- [${t(dict, 'pwa.promo.title')}](${base}/app) ([${t(dict, 'home.footer.install')}](${base}/install))`,
      '',
      `## ${t(dict, 'home.safe.title')}`,
      '',
      t(dict, 'home.safe.lead'),
      '',
      `## ${t(dict, 'home.limits.title')}`,
      '',
      ...[1, 2, 3, 4, 5, 6].map((n) => `- ${t(dict, `home.limits.${n}.title`)}: ${t(dict, `home.limits.${n}.text`)}`),
      '',
      `## ${t(dict, 'nav.tools')}`,
      '',
      ...tools.map((tool) => `- [${t(dict, tool.navLabelKey)}](${base}/tools/${tool.slug}): ${t(dict, `${tool.i18nPrefix}.subtitle`)}`),
      '',
      '## Reference',
      '',
      `- [${t(dict, 'home.footer.security')}](${base}/security)`,
      `- [${t(dict, 'home.footer.about')}](${base}/about)`,
      `- [${t(dict, 'home.footer.changelog')}](${base}/changelog)`,
      `- [Licenses](${base}/licenses)`,
      `- [llms.txt](${base}/llms.txt)`,
      `- [Sitemap](${base}/sitemap.xml)`,
      `- ${t(dict, 'home.footer.contact')}: ${hello} (security: ${securityEmail})`,
    ];
    if (!isWhitelabeled()) lines.push(`- [GitHub](${REPO_URL})`);
    return `${lines.join('\n')}\n`;
  }

  if (cleanPath === '/share') {
    const title = t(dict, 'share.meta.title');
    const description = t(dict, 'share.meta.description');
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, 'landing.paths.share.title')}`,
      '',
      t(dict, 'landing.paths.share.text'),
      '',
      description,
      '',
      `- [${t(dict, 'home.footer.decrypt')}](${base}/u)`,
      `- [${t(dict, 'home.footer.security')}](${base}/security)`,
      '',
    ].join('\n');
  }

  if (cleanPath === '/u') {
    const title = t(dict, 'decryptPage.meta.title');
    const description = t(dict, 'decryptPage.meta.description');
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, 'decryptPage.h1')}`,
      '',
      t(dict, 'decryptPage.subtitle'),
      '',
      description,
      '',
      `- [${t(dict, 'nav.send')}](${base}/share)`,
      `- [${t(dict, 'home.footer.security')}](${base}/security)`,
      '',
    ].join('\n');
  }

  if (cleanPath === '/chat') {
    const title = t(dict, 'chat.meta.createTitle');
    const description = t(dict, 'chat.meta.createDescription');
    const about = aboutSections(dict, 'chat');
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, 'chat.pageTitle')}`,
      '',
      t(dict, 'chat.pageSubtitle'),
      ...(about.length ? ['', `## ${t(dict, 'tools.about.title')}`, '', ...about] : []),
      '',
    ].join('\n');
  }

  if (cleanPath === '/whiteboard') {
    const title = t(dict, 'whiteboard.meta.createTitle');
    const description = t(dict, 'whiteboard.meta.createDescription');
    const about = aboutSections(dict, 'whiteboard');
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, 'whiteboard.pageTitle')}`,
      '',
      t(dict, 'whiteboard.pageSubtitle'),
      ...(about.length ? ['', `## ${t(dict, 'tools.about.title')}`, '', ...about] : []),
      '',
    ].join('\n');
  }

  if (cleanPath === '/keys') {
    const title = t(dict, 'keys.meta.title');
    const description = t(dict, 'keys.meta.description');
    const about = aboutSections(dict, 'keys');
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, 'keys.h1')}`,
      '',
      t(dict, 'keys.lead'),
      ...(about.length ? ['', `## ${t(dict, 'tools.about.title')}`, '', ...about] : []),
      '',
    ].join('\n');
  }

  if (cleanPath === '/install') {
    const title = t(dict, 'install.meta.title');
    const description = t(dict, 'install.meta.description');
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, 'install.h1')}`,
      '',
      t(dict, 'install.subtitle'),
      '',
      `- ${t(dict, 'pwa.feature.1.title')}`,
      `- ${t(dict, 'pwa.feature.2.title')}`,
      `- ${t(dict, 'pwa.feature.3.title')}`,
      `- ${t(dict, 'pwa.feature.4.title')}`,
      '',
      `## ${t(dict, 'install.manual.title')}`,
      '',
      `### ${t(dict, 'install.ios.title')}`,
      '',
      `1. ${t(dict, 'install.ios.1')}`,
      `2. ${t(dict, 'install.ios.2')}`,
      `3. ${t(dict, 'install.ios.3')}`,
      '',
      `### ${t(dict, 'install.android.title')}`,
      '',
      `1. ${t(dict, 'install.android.1')}`,
      `2. ${t(dict, 'install.android.2')}`,
      `3. ${t(dict, 'install.android.3')}`,
      '',
    ].join('\n');
  }

  if (cleanPath === '/app') {
    const title = t(dict, 'pwa.promo.title');
    const description = t(dict, 'pwa.promo.text');
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${title}`,
      '',
      t(dict, 'pwa.promo.lead'),
      '',
      description,
      '',
      `- ${t(dict, 'pwa.feature.1.title')}`,
      `- ${t(dict, 'pwa.feature.2.title')}`,
      `- ${t(dict, 'pwa.feature.3.title')}`,
      `- ${t(dict, 'pwa.feature.4.title')}`,
      '',
      `- [${t(dict, 'home.footer.install')}](${base}/install)`,
      '',
    ].join('\n');
  }

  if (cleanPath === '/about') {
    const linked = (key: string) => linkedParts(t(dict, key))
      .map(({ text, href }) => (href ? `[${text}](${href.startsWith('/') ? base + href : href})` : text))
      .join('');
    return [
      frontmatter(t(dict, 'about.meta.title'), t(dict, 'about.meta.description'), url, locale),
      '',
      `# ${t(dict, 'about.h1')}`,
      '',
      linked('about.lead'),
      '',
      `## ${t(dict, 'about.what.title')}`,
      '',
      linked('about.what.body'),
      '',
      `## ${t(dict, 'about.check.title')}`,
      '',
      linked('about.check.body'),
      '',
      `## ${t(dict, 'about.help.title')}`,
      '',
      ...[1, 2, 3, 4].map((n) => `- ${linked(`about.help.${n}`)}`),
      '',
      `## ${t(dict, 'about.thanks.title')}`,
      '',
      linked('about.thanks.body'),
      '',
    ].join('\n');
  }

  if (cleanPath === '/changelog') {
    return [
      frontmatter(t(dict, 'changelog.meta.title'), t(dict, 'changelog.meta.description'), url, locale),
      '',
      `# ${t(dict, 'changelog.h1')}`,
      '',
      t(dict, 'changelog.lead'),
      '',
      ...CHANGELOG.flatMap(({ date, id }) => [`## ${t(dict, `changelog.${id}.title`)}`, '', formatChangeDate(date, locale), '', t(dict, `changelog.${id}.text`), '']),
    ].join('\n');
  }

  if (cleanPath === '/security') {
    const title = t(dict, 'security.meta.title');
    const description = t(dict, 'security.meta.description');
    const lines = [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, 'security.h1')}`,
      '',
      t(dict, 'security.subtitle'),
      '',
      `- ${t(dict, 'security.glance.1')}`,
      `- ${t(dict, 'security.glance.2')}`,
      `- ${t(dict, 'security.glance.3')}`,
      `- ${t(dict, 'security.glance.4')}`,
      '',
      `## ${t(dict, 'security.noAccounts.title')}`,
      '',
      t(dict, 'security.noAccounts.text'),
      '',
      `## ${t(dict, 'security.clientSide.title')}`,
      '',
      t(dict, 'security.clientSide.p1'),
      '',
      t(dict, 'security.clientSide.p2'),
      '',
      `## ${t(dict, 'security.share.title')}`,
      '',
      ...[1, 2, 3, 4, 5, 6, 7].map((n) => t(dict, `security.share.p${n}`)),
      '',
      `## ${t(dict, 'security.recipients.title')}`,
      '',
      ...[1, 2, 3, 4].map((n) => t(dict, `security.recipients.p${n}`)),
      '',
      `## ${t(dict, 'security.chat.title')}`,
      '',
      t(dict, 'security.chat.p4'),
      ...[1, 2, 3, 5, 6].map((n) => t(dict, `security.chat.p${n}`)),
      '',
      `## ${t(dict, 'security.shortening.title')}`,
      '',
      t(dict, 'security.shortening.p1'),
      '',
      t(dict, 'security.shortening.p2'),
      '',
      `## ${t(dict, 'security.cookies.title')}`,
      '',
      t(dict, 'security.cookies.p1'),
      '',
      t(dict, 'security.cookies.p2'),
      '',
      `## ${t(dict, 'security.network.title')}`,
      '',
      ...[1, 2, 3, 4, 5].map((n) => `- ${t(dict, `security.network.li${n}`)}`),
      '',
      `## ${t(dict, 'security.thirdParty.title')}`,
      '',
      t(dict, 'security.thirdParty.p1'),
      '',
      t(dict, 'security.thirdParty.p2'),
      '',
      `## ${t(dict, 'security.disclosure.title')}`,
      '',
      t(dict, 'security.disclosure.text'),
      '',
      t(dict, 'security.nonLegal.text'),
    ];
    return `${lines.join('\n')}\n`;
  }

  if (cleanPath === '/licenses') {
    const title = t(dict, 'licenses.meta.title');
    const description = t(dict, 'licenses.meta.description');
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, 'licenses.h1')}`,
      '',
      t(dict, 'licenses.lead'),
      '',
      `## ${t(dict, 'licenses.icons.title')}`,
      '',
      formatLicensesBody(dict, 'licenses.icons.body', origin),
      '',
      `## ${t(dict, 'licenses.fonts.title')}`,
      '',
      formatLicensesBody(dict, 'licenses.fonts.body', origin),
      '',
      `## ${t(dict, 'licenses.deps.title')}`,
      '',
      formatLicensesBody(dict, 'licenses.deps.body', origin),
      '',
    ].join('\n');
  }

  const tool = tools.find((entry) => `/tools/${entry.slug}` === cleanPath);
  if (tool) {
    const title = t(dict, `${tool.i18nPrefix}.meta.title`);
    const description = t(dict, `${tool.i18nPrefix}.meta.description`);
    const about = aboutSections(dict, tool.i18nPrefix);
    return [
      frontmatter(title, description, url, locale),
      '',
      `# ${t(dict, `${tool.i18nPrefix}.h1`)}`,
      '',
      t(dict, `${tool.i18nPrefix}.subtitle`),
      ...(about.length ? ['', `## ${t(dict, 'tools.about.title')}`, '', ...about] : []),
      '',
    ].join('\n');
  }

  return null;
}

export function renderMarkdownNotFound(origin: string, locale: Locale, requestedPath = '/404'): string {
  const base = origin.replace(/\/$/, '');
  const dict = getTranslations(locale);
  const title = t(dict, '404.meta.title');
  const description = t(dict, '404.meta.description');
  return [
    frontmatter(title, description, `${base}${requestedPath}`, locale, 404),
    '',
    `# ${t(dict, '404.h1')}`,
    '',
    t(dict, '404.text'),
    '',
    `- [${t(dict, '404.ctaPrimary')}](${base}/)`,
    `- [llms.txt](${base}/llms.txt)`,
    `- [Sitemap](${base}/sitemap.xml)`,
    '',
  ].join('\n');
}
