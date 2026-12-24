#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const USAGE = `Usage: node scripts/verify-deployment.mjs <site-url> [--dist <dir>] [--concurrency <n>] [--timeout <ms>] [--verbose]

Compares a deployed site with a local build of the same commit. Nothing is built here:
run "pnpm build" on the commit named in the site's /build-integrity.json first.

  <site-url>       origin to check, for example https://encrypt.click
  --dist <dir>     local build output (default: dist/client)
  --concurrency    parallel requests (default: 8)
  --timeout        per-request timeout in milliseconds (default: 30000)
  --verbose        list every file that matched

Exit status: 0 everything matches, 1 at least one mismatch, 2 the check could not run.`;

const MANIFEST_NAME = 'build-integrity.json';
const LOCALE_PREFIX = /^\/(?:cs|de|es|fr|sk|pl)(?=\/|$)/;
const NOT_SERVED = new Set(['/_headers', '/_redirects', '/_routes.json', '/_worker.js', '/.assetsignore']);
const MISSING_PAGE = '/__verify-deployment-missing-page';
const ERROR_PAGE = /\/(403|404|500)(?:\/index)?\.html$/;
const COMMIT_ID = /^[0-9a-f]{40}$/;
// Only the digits: the icon beside them still has to match.
const STAR_BADGE = /(?<=<span class="site-footer__stars"[^>]*><svg\b[^>]*>(?:<path\b[^>]*>)+<\/svg>)[\d,]+(?=<\/span>)/g;
// A build that could not reach GitHub has no badge at all. Plain shapes and digits only, so nothing active can hide in it.
const WHOLE_BADGE = /<span class="site-footer__stars"(?: data-astro-cid-\w+)?><svg(?: (?:xmlns|viewBox|width|height|focusable|class|aria-hidden)="[^"<>]*"| data-astro-cid-\w+)*>(?:<path(?: (?:fill|d)="[^"<>]*")+\s*\/>)+<\/svg>[\d,]+<\/span>/g;
// Cloudflare appends a bot-detection snippet to every HTML response when JavaScript Detections is on. The CSP has no nonce
// for it, so browsers refuse to run it. It comes in the two loaders below; only its per-request values vary. A nonce in
// the CSP would let it run, which the header comparison reports.
const CLOUDFLARE_LOADERS = [
  String.raw`var a=document.createElement('script');a.src='/cdn-cgi/challenge-platform/scripts/jsd/main.js';`,
  String.raw`var l=window.parent.location,o;try{o=new URL(l.origin).origin}catch(e){try{o=new URL(new URL(l.href).origin).origin}catch(e){o=''}}var u='/cdn-cgi/challenge-platform/scripts/jsd/main.js?ray=@RAY@',a=document.createElement('script');a.src=o?new URL(u,o).href:u;`,
];
const cloudflareSnippet = (loader) => String.raw`<script>(function(){function c(){var b=a.contentDocument||(a.contentWindow&&a.contentWindow.document);if(b){var d=b.createElement('script');d.innerHTML="window.__CF$cv$params={r:'@R@',t:'@T@'};${loader}document.getElementsByTagName('head')[0].appendChild(a);";b.getElementsByTagName('head')[0].appendChild(d)}}if(document.body){var a=document.createElement('iframe');a.height=1;a.width=1;a.style.position='absolute';a.style.top=0;a.style.left=0;a.style.border='none';a.style.visibility='hidden';document.body.appendChild(a);if('loading'!==document.readyState)c();else if(window.addEventListener)document.addEventListener('DOMContentLoaded',c);else{var e=document.onreadystatechange||function(){};document.onreadystatechange=function(b){e(b);'loading'!==document.readyState&&(document.onreadystatechange=e,c())}}}})();</script>`;
const CLOUDFLARE_INJECTION = new RegExp(CLOUDFLARE_LOADERS.map((loader) => cloudflareSnippet(loader)
  .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  .replace('<script>', '<script(?: nonce="[A-Za-z0-9+/=]+")?>')
  .replace("var d=b\\.createElement\\('script'\\);", "var d=b\\.createElement\\('script'\\);(?:d\\.nonce='[A-Za-z0-9+/=]+';)?")
  .replace("document\\.createElement\\('script'\\);a\\.src", "document\\.createElement\\('script'\\);(?:a\\.nonce='[A-Za-z0-9+/=]+';)?a\\.src")
  .replace('@R@', '[0-9a-f]+')
  .replace('@T@', '[A-Za-z0-9+/=_.-]+')
  .replace('@RAY@', '[0-9a-f]+')).join('|'), 'g');
const ISLAND_UID = /(?<=<astro-island\b[^>]*?\buid=")[A-Za-z0-9]+(?=")/g;
const PLATFORM_HEADERS = new Set(['server']);
const NOTES = {
  stars: { short: 'GitHub star count', summary: 'identical except the GitHub star count in the footer' },
  uids: { short: 'Astro island ids', summary: 'identical except Astro island ids, which depend on the build path' },
  cloudflare: { short: 'Cloudflare bot-detection script', summary: "served with Cloudflare's bot-detection script appended" },
};
const MAX_PER_KIND = 8;

function fail(message, code = 2) {
  console.error(message);
  process.exit(code);
}

function parseArgs(argv) {
  const options = { dist: 'dist/client', concurrency: 8, timeout: 30_000, verbose: false, site: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    } else if (arg === '--verbose') {
      options.verbose = true;
    } else if (arg === '--dist' || arg === '--concurrency' || arg === '--timeout') {
      const value = argv[++i];
      if (value === undefined) fail(`${arg} needs a value\n\n${USAGE}`);
      if (arg === '--dist') options.dist = value;
      else if (!/^\d+$/.test(value) || Number(value) < 1) fail(`${arg} needs a positive number\n\n${USAGE}`);
      else options[arg.slice(2)] = Number(value);
    } else if (arg.startsWith('-')) {
      fail(`Unknown option ${arg}\n\n${USAGE}`);
    } else if (options.site === null) {
      options.site = arg;
    } else {
      fail(`Unexpected argument ${arg}\n\n${USAGE}`);
    }
  }
  if (!options.site) fail(USAGE);
  let url;
  try {
    url = new URL(options.site);
  } catch {
    fail(`Not a valid URL: ${options.site}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail('The site URL must start with https:// or http://');
  options.origin = url.origin;
  return options;
}

// Much of the report is text the checked site chose, so it must not be able to move the cursor or start a line of its own.
const printable = (text) => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '?');
const say = (line) => console.log(printable(line));

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const short = (hash) => (hash ? hash.slice(0, 12) : 'none');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Strings are handled as latin1 so every byte survives the round trip.
function stripFromHtml(publicPath, buffer, pattern) {
  if (!publicPath.endsWith('.html')) return buffer;
  const text = buffer.toString('latin1');
  const stripped = text.replace(pattern, '');
  return stripped === text ? buffer : Buffer.from(stripped, 'latin1');
}

const withoutCloudflare = (publicPath, buffer) => stripFromHtml(publicPath, buffer, CLOUDFLARE_INJECTION);
const withoutStars = (publicPath, buffer) => stripFromHtml(publicPath, buffer, STAR_BADGE);
const withoutBadge = (publicPath, buffer) => stripFromHtml(publicPath, buffer, WHOLE_BADGE);
const hasBadge = (buffer) => buffer.includes('site-footer__stars"');
const withoutUids = (publicPath, buffer) => stripFromHtml(publicPath, buffer, ISLAND_UID);

function explainDifference(publicPath, a, b) {
  const normalizers = { stars: hasBadge(a) === hasBadge(b) ? withoutStars : withoutBadge, uids: withoutUids };
  for (const names of [['stars'], ['uids'], ['stars', 'uids']]) {
    const normalize = (buffer) => names.reduce((current, name) => normalizers[name](publicPath, current), buffer);
    if (sha256(normalize(a)) === sha256(normalize(b))) return names;
  }
  return null;
}

function firstDifference(a, b) {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : length;
}

function excerpt(buffer, offset) {
  const start = Math.max(0, offset - 30);
  return buffer.subarray(start, start + 90).toString('latin1').replace(/[^\x20-\x7e]/g, '.');
}

async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

async function readLocal(distDir) {
  let paths;
  try {
    paths = await walk(distDir);
  } catch {
    fail(`Cannot read the local build at ${distDir}. Run "pnpm build" first or pass --dist.`);
  }
  const files = new Map();
  let manifest = null;
  for (const full of paths) {
    const publicPath = `/${path.relative(distDir, full).split(path.sep).join('/')}`;
    const bytes = await readFile(full);
    if (publicPath === `/${MANIFEST_NAME}`) {
      try {
        manifest = JSON.parse(bytes.toString('utf8'));
      } catch {
        fail(`${full} is not valid JSON`);
      }
      continue;
    }
    files.set(publicPath, bytes);
  }
  if (files.size === 0) fail(`${distDir} contains no files`);
  return { files, manifest };
}

function rootDigestOf(files) {
  return sha256(Buffer.from(
    Object.keys(files).sort().map((file) => `${file}:${files[file].sha256}:${files[file].bytes}`).join('\n'),
    'utf8',
  ));
}

function encodePath(publicPath) {
  return publicPath.split('/').map(encodeURIComponent).join('/');
}

function routesFor(publicPath, routes) {
  if (!publicPath.endsWith('.html')) return [publicPath];
  const addresses = Object.entries(routes).filter(([route, file]) => file === publicPath && route !== publicPath).map(([route]) => route);
  return addresses.length > 0 ? addresses.sort((a, b) => b.length - a.length) : [publicPath];
}

function requestsFor(publicPath, routes) {
  const addresses = routesFor(publicPath, routes);
  const prefix = LOCALE_PREFIX.exec(addresses[0])?.[0] ?? '';
  const errorStatus = Number(ERROR_PAGE.exec(publicPath)?.[1] ?? 0);
  return {
    prefixed: prefix ? addresses[0] : null,
    language: prefix.slice(1) || 'en',
    paths: errorStatus === 404 ? [MISSING_PAGE] : addresses.map((address) => address.slice(prefix.length) || '/'),
    statuses: errorStatus === 404 ? [404] : errorStatus ? [200, errorStatus] : [200],
    // Cloudflare answers /403 and /500 with the English file for every visitor.
    english: prefix && errorStatus && errorStatus !== 404 ? [`/${errorStatus}.html`, `/${errorStatus}/index.html`] : [],
  };
}

function routeDifferences(a, b) {
  const other = b && typeof b === 'object' ? b : {};
  return [...new Set([...Object.keys(a), ...Object.keys(other)])].filter((route) => a[route] !== other[route]).sort();
}

function patternRegExp(pattern) {
  const source = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/:[A-Za-z]\w*/g, '[^/]+');
  return new RegExp(`^${source}$`);
}

function parseHeadersFile(text) {
  const rules = [];
  const ignored = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = { pattern: raw.trim(), matches: patternRegExp(raw.trim().replace(/^https?:\/\/[^/]+/, '')), headers: [] };
      rules.push(current);
      continue;
    }
    const line = raw.trim();
    if (line.startsWith('!')) {
      ignored.push(line);
      continue;
    }
    const colon = line.indexOf(':');
    if (current && colon > 0) current.headers.push([line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim()]);
  }
  return { rules, ignored };
}

function expectedHeaders(rules, requestPath) {
  const merged = new Map();
  for (const rule of rules) {
    if (!rule.matches.test(requestPath)) continue;
    for (const [name, value] of rule.headers) merged.set(name, merged.has(name) ? `${merged.get(name)}, ${value}` : value);
  }
  return merged;
}

function parseRedirectsFile(text) {
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [from, to, status = '301'] = line.split(/\s+/);
    if (from && to && !/[*:]/.test(from)) rules.push({ from, to, status: Number(status) });
  }
  return rules;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const { origin } = options;
  const problems = [];
  const notes = [];
  const problem = (kind, detail, extra = []) => problems.push({ kind, detail, extra });

  async function request(url, { redirect = 'follow', language = 'en', statuses = [] } = {}) {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await fetch(url, {
          redirect,
          cache: 'no-store',
          headers: { 'accept': '*/*', 'accept-language': language, 'cache-control': 'no-cache', 'user-agent': 'encrypt-click-verify/1' },
          signal: AbortSignal.timeout(options.timeout),
        });
        if ((response.status === 429 || response.status >= 500) && !statuses.includes(response.status) && attempt < 3) {
          const wait = Math.min(Number(response.headers.get('retry-after')) || attempt, 10);
          await response.body?.cancel();
          await sleep(wait * 1000);
          continue;
        }
        const body = redirect === 'manual' ? Buffer.alloc(0) : Buffer.from(await response.arrayBuffer());
        return { response, body };
      } catch (error) {
        lastError = error;
        await sleep(400 * attempt);
      }
    }
    throw lastError;
  }

  console.log(`Verifying ${origin} against ${options.dist}\n`);

  const local = await readLocal(path.resolve(options.dist));
  if (!local.manifest?.routes || typeof local.manifest.routes !== 'object') fail(`${options.dist} has no usable ${MANIFEST_NAME}, so the addresses to check are unknown. Run "pnpm build" first.`);
  const localRoutes = local.manifest.routes;

  let liveManifest;
  try {
    const { response, body } = await request(`${origin}/${MANIFEST_NAME}?ec_verify=${Date.now()}`);
    if (!response.ok) fail(`${origin}/${MANIFEST_NAME} answered ${response.status}; this deployment publishes no build manifest.`);
    liveManifest = JSON.parse(body.toString('utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) fail(`${origin}/${MANIFEST_NAME} is not valid JSON`);
    fail(`Could not fetch ${origin}/${MANIFEST_NAME}: ${error.cause?.code ?? error.message}`);
  }
  if (!liveManifest || typeof liveManifest.files !== 'object' || liveManifest.files === null) fail('The deployed build manifest has no file list');

  const describe = (manifest) => `commit ${manifest.commitSha ?? 'unknown'}${manifest.sourceDate ? `, source date ${manifest.sourceDate}` : ''}${manifest.build?.node ? `, node ${manifest.build.node}` : ''}`;
  say(`  deployed  ${describe(liveManifest)}`);
  say(`  local     ${describe(local.manifest)}`);
  console.log('');

  const declaredSha = liveManifest.commitSha || 'unknown';
  const liveSha = COMMIT_ID.test(declaredSha) && typeof declaredSha === 'string' ? declaredSha : 'unknown';
  const localSha = local.manifest.commitSha;
  if (declaredSha !== 'unknown' && liveSha === 'unknown') {
    problem('manifest', 'the deployed manifest names no valid commit');
  } else if (liveSha === 'unknown') {
    notes.push('The deployment does not say which commit it was built from.');
  } else if (!localSha || localSha === 'unknown') {
    notes.push('The local build does not record its commit, so the commit could not be compared.');
  } else if (liveSha !== localSha) {
    problem('commit', `the local build is of ${localSha.slice(0, 12)} but the deployment is ${liveSha.slice(0, 12)}`, [
      `Check out the deployed commit and build it: git checkout ${liveSha} && pnpm install --frozen-lockfile && pnpm build`,
    ]);
  }
  if (liveManifest.build?.lockfileSha256 && local.manifest.build?.lockfileSha256 && liveManifest.build.lockfileSha256 !== local.manifest.build.lockfileSha256) {
    notes.push('The dependency lockfile differs from the one the deployment was built with.');
  }

  const declaredFiles = liveManifest.files;
  if (typeof liveManifest.rootDigest === 'string' && rootDigestOf(declaredFiles) !== liveManifest.rootDigest) {
    problem('manifest', 'the deployed manifest is not consistent with its own root digest');
  }
  const movedRoutes = routeDifferences(localRoutes, liveManifest.routes);
  if (movedRoutes.length > 0) {
    problem('manifest', `the deployed manifest maps ${movedRoutes.length} address${movedRoutes.length === 1 ? '' : 'es'} differently from the local build, first ${movedRoutes[0]}`);
  }

  const livePaths = Object.keys(declaredFiles).sort();
  const localPaths = [...local.files.keys()].sort();
  for (const file of livePaths) {
    if (!file.startsWith('/') || file.split('/').includes('..')) problem('manifest', `unexpected path in the deployed manifest: ${file}`);
    else if (!local.files.has(file)) problem('missing locally', file, ['listed by the deployment but absent from the local build']);
  }
  for (const file of localPaths) {
    if (!(file in declaredFiles)) problem('unlisted', file, ['present in the local build but not listed by the deployment']);
  }

  const toFetch = livePaths.filter((file) => local.files.has(file) && !NOT_SERVED.has(file));
  for (const file of livePaths.filter((entry) => local.files.has(entry) && NOT_SERVED.has(entry))) {
    const declared = declaredFiles[file].sha256;
    const actual = sha256(local.files.get(file));
    if (declared !== actual) problem('mismatch', file, [`not served publicly; local ${short(actual)} differs from the hash in the deployed manifest ${short(declared)}`]);
  }
  const headerRules = local.files.has('/_headers') ? parseHeadersFile(local.files.get('/_headers').toString('utf8')) : { rules: [], ignored: [] };
  if (headerRules.ignored.length > 0) notes.push('Header removal rules ("! name") in _headers are not checked.');
  if (headerRules.rules.some((rule) => rule.headers.some(([name]) => PLATFORM_HEADERS.has(name)))) notes.push('The Server header is set by the hosting platform and is not compared.');
  const matched = [];
  let challenged = 0;
  const headerChecks = { paths: 0, headers: 0 };
  const headerProblems = [];

  const notServed = [];

  async function checkLocaleRedirect(file, prefixed, clean) {
    try {
      const { response } = await request(`${origin}${encodePath(prefixed)}`, { redirect: 'manual' });
      const location = response.headers.get('location');
      const target = location ? new URL(location, origin) : null;
      if (response.status !== 301 || !target || target.origin !== origin || target.pathname.replace(/\/$/, '') !== clean.replace(/\/$/, '')) {
        problem('redirect', file, [`${prefixed} should redirect permanently to ${clean}, got ${response.status}${location ? ` to ${location}` : ''}`]);
      }
    } catch (error) {
      problem('unreachable', file, [`${prefixed}: ${error.cause?.code ?? error.message}`]);
    }
  }

  function compareBody(file, body) {
    const localBytes = local.files.get(file);
    const served = withoutCloudflare(file, body);
    const manifestHash = declaredFiles[file].sha256;
    const details = [];
    const ignored = [];
    if (served !== body) ignored.push('cloudflare');
    if (sha256(served) !== manifestHash) details.push(`served ${short(sha256(served))} differs from the deployed manifest ${short(manifestHash)}`);
    if (sha256(localBytes) !== sha256(served)) {
      const explained = explainDifference(file, localBytes, served);
      if (explained) {
        ignored.push(...explained);
      } else {
        const offset = firstDifference(localBytes, served);
        const settle = (buffer) => withoutUids(file, withoutStars(file, buffer));
        const settledLocal = settle(localBytes);
        const settledServed = settle(served);
        const settledOffset = firstDifference(settledLocal, settledServed);
        details.push(
          `local ${short(sha256(localBytes))} differs from served ${short(sha256(served))}, first difference at byte ${offset}`,
          `local  ${excerpt(localBytes, offset)}`,
          `served ${excerpt(served, offset)}`,
        );
        if (settledOffset !== -1 && settledOffset !== offset) {
          details.push(
            `after ignoring island ids and the star count the first difference is at byte ${settledOffset} (local ${settledLocal.length} bytes, served ${settledServed.length})`,
            `local  ${excerpt(settledLocal, settledOffset)}`,
            `served ${excerpt(settledServed, settledOffset)}`,
          );
        }
      }
    }
    return { details, ignored };
  }

  await mapLimit(toFetch, options.concurrency, async (file) => {
    const { prefixed, language, paths, statuses, english } = requestsFor(file, localRoutes);
    if (prefixed) await checkLocaleRedirect(file, prefixed, prefixed.replace(LOCALE_PREFIX, '') || '/');
    const ignored = new Set();
    for (const requestPath of paths) {
      const shown = prefixed ? `${requestPath} in ${language}` : requestPath;
      let result;
      try {
        result = await request(`${origin}${encodePath(requestPath)}`, { language, statuses });
      } catch (error) {
        problem('unreachable', file, [`${shown}: ${error.cause?.code ?? error.message}`]);
        return;
      }
      const { response, body } = result;
      if (new URL(response.url).origin !== origin) {
        problem('redirect', file, [`${shown} ended up at ${response.url}`]);
        return;
      }
      if (response.headers.get('cf-mitigated') === 'challenge') {
        challenged++;
        return;
      }
      if (!statuses.includes(response.status)) {
        problem('status', file, [`${shown} answered ${response.status}, expected ${statuses.join(' or ')}`]);
        return;
      }
      headerChecks.paths++;
      for (const [name, expected] of expectedHeaders(headerRules.rules, requestPath)) {
        if (PLATFORM_HEADERS.has(name)) continue;
        headerChecks.headers++;
        const actual = response.headers.get(name);
        if (actual !== expected) headerProblems.push({ file: shown, name, expected, actual });
      }

      const compared = compareBody(file, body);
      if (compared.details.length > 0) {
        if (english.some((name) => local.files.has(name) && name in declaredFiles && compareBody(name, body).details.length === 0)) notServed.push(file);
        else problem('mismatch', file, [`requested at ${shown}`, ...compared.details]);
        return;
      }
      for (const note of compared.ignored) ignored.add(note);
    }
    matched.push({ file, ignored: [...ignored] });
  });
  if (notServed.length > 0) notes.push(`Not compared, because the site answers their address with the English page: ${notServed.sort().join(', ')}`);
  const headerGroups = new Map();
  for (const item of headerProblems.sort((a, b) => a.file.localeCompare(b.file))) {
    const key = JSON.stringify([item.name, item.expected, item.actual]);
    if (!headerGroups.has(key)) headerGroups.set(key, { ...item, count: 0 });
    headerGroups.get(key).count++;
  }
  for (const item of headerGroups.values()) {
    problem('header', `${item.name} on ${item.count} response${item.count === 1 ? '' : 's'}, first ${item.file}`, [`expected ${item.expected}`, `served   ${item.actual ?? 'missing'}`]);
  }

  const redirects = local.files.has('/_redirects') ? parseRedirectsFile(local.files.get('/_redirects').toString('utf8')) : [];
  await mapLimit(redirects, options.concurrency, async ({ from, to, status }) => {
    try {
      const { response } = await request(`${origin}${encodePath(from)}`, { redirect: 'manual' });
      const location = response.headers.get('location');
      const target = location ? new URL(location, origin) : null;
      const wanted = new URL(to, origin);
      const cleanFrom = from.replace(LOCALE_PREFIX, '') || '/';
      const redirected = response.status === status && target && target.origin === wanted.origin && target.pathname + target.search === wanted.pathname + wanted.search;
      const toCleanPath = LOCALE_PREFIX.test(from) && response.status === 301 && target && target.origin === origin && target.pathname === cleanFrom;
      const servedPage = response.status === 200 && (from in localRoutes || `${from}/` in localRoutes);
      if (!redirected && !toCleanPath && !servedPage) {
        problem('redirect rule', `${from} -> ${to}`, [`served ${response.status}${location ? ` to ${location}` : ''}, expected ${status}`]);
      }
    } catch (error) {
      problem('unreachable', from, [error.cause?.code ?? error.message]);
    }
  });

  const byNote = (note) => matched.filter((item) => item.ignored.includes(note)).length;
  const exact = matched.filter((item) => item.ignored.length === 0).length;
  const skipped = [...NOT_SERVED].filter((file) => local.files.has(file));
  if (options.verbose) {
    for (const item of matched.sort((a, b) => a.file.localeCompare(b.file))) {
      const notes = item.ignored.map((note) => NOTES[note].short).join(', ');
      say(`  ok        ${item.file}${notes ? ` (ignored: ${notes})` : ''}`);
    }
    console.log('');
  }

  if (challenged > 0 && problems.length === 0) fail(`Cloudflare answered ${challenged} request${challenged === 1 ? '' : 's'} with a bot challenge, so those files could not be compared. Run this from another network.`);
  if (challenged > 0) notes.push(`Cloudflare answered ${challenged} request${challenged === 1 ? '' : 's'} with a bot challenge; those files were not compared.`);
  const failedKinds = new Set(problems.map((item) => item.kind));
  const row = (ok, label, detail) => say(`  ${ok ? 'OK      ' : 'MISMATCH'} ${label.padEnd(10)} ${detail}`);
  const commitKnown = liveSha !== 'unknown' && localSha && localSha !== 'unknown';
  const fileKinds = ['mismatch', 'missing locally', 'unlisted', 'unreachable', 'status', 'redirect'];
  row(!failedKinds.has('commit'), 'commit', commitKnown ? `${liveSha.slice(0, 12)} deployed, local build ${liveSha === localSha ? 'matches' : 'differs'}` : 'not comparable');
  row(!failedKinds.has('manifest'), 'manifest', `${livePaths.length} files listed, root digest ${short(liveManifest.rootDigest)}${local.manifest.rootDigest === liveManifest.rootDigest ? ' equals the local one' : ''}`);
  row(!fileKinds.some((kind) => failedKinds.has(kind)), 'files', `${[`${exact} identical`, ...Object.keys(NOTES).filter(byNote).map((note) => `${byNote(note)} ${NOTES[note].summary}`)].join(', ')}, compared with what ${origin} serves`);
  row(!failedKinds.has('header'), 'headers', `${headerChecks.headers} header values on ${headerChecks.paths} responses compared with _headers`);
  row(!failedKinds.has('redirect rule'), 'redirects', `${redirects.length} rules compared with _redirects`);
  if (skipped.length > 0) say(`  note     ${skipped.join(', ')} are not served by the platform: _headers and _redirects were checked through the responses above, and each local file through the hash in the deployed manifest`);
  for (const note of notes) say(`  note     ${note}`);

  if (problems.length > 0) {
    problems.sort((a, b) => a.kind.localeCompare(b.kind) || a.detail.localeCompare(b.detail));
    const shown = new Map();
    for (const item of problems) {
      const count = shown.get(item.kind) ?? 0;
      shown.set(item.kind, count + 1);
      if (count === 0) console.log('');
      if (count < MAX_PER_KIND) {
        say(`  MISMATCH ${item.kind}: ${item.detail}`);
        for (const extra of item.extra) say(`             ${extra}`);
      }
    }
    for (const [kind, count] of shown) if (count > MAX_PER_KIND) console.log(`  ... and ${count - MAX_PER_KIND} more ${kind} problems`);
    if (fileKinds.some((kind) => failedKinds.has(kind) && kind !== 'status')) {
      console.log('\n  hint     Builds are byte-identical on the same operating system. The deployment is built on Linux (ubuntu-latest in CI); on Windows rebuild in WSL or Docker.');
    }
    console.log(`\nFAILED: ${problems.length} problem${problems.length === 1 ? '' : 's'}. ${origin} does not match this build.`);
    process.exit(1);
  }
  const except = notServed.length > 0 ? `, except ${notServed.length} page${notServed.length === 1 ? '' : 's'} it does not serve, named above` : '';
  console.log(`\nOK: ${origin} serves exactly this build${liveSha !== 'unknown' ? ` (commit ${liveSha.slice(0, 12)})` : ''}${except}.`);
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

main().catch((error) => fail(printable(`Verification could not finish: ${error.message}`)));
