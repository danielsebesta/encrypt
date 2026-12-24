import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setRuntimeEnv } from '../src/platform/env';
import {
  PRODUCT_NAME,
  applySiteBrand,
  brandHtml,
  brandText,
  isWhitelabeled,
  siteContact,
  siteHello,
  siteName,
} from '../src/lib/siteBrand';
import { getTranslations } from '../src/lib/i18n';
import { createApp } from '../src/server/app';
import type { Platform } from '../src/platform/types';

afterEach(() => setRuntimeEnv({}));

test('SITE_NAME unset keeps Encrypt.click branding', () => {
  setRuntimeEnv({});
  assert.equal(siteName(), PRODUCT_NAME);
  assert.equal(isWhitelabeled(), false);
  assert.equal(brandText('Welcome to Encrypt.click'), 'Welcome to Encrypt.click');
  assert.equal(getTranslations('en')['meta.defaultTitle'], 'Encrypt.click | Free private file sharing, chat and calls');
});

test('default contacts on the official brand', () => {
  setRuntimeEnv({});
  assert.equal(siteContact(), 'security@encrypt.click');
  assert.equal(siteHello(), 'hello@encrypt.click');
});

test('SITE_NAME rewrites UI copy but not protocol labels in HTML', () => {
  setRuntimeEnv({
    SITE_NAME: 'Acme Vault',
    PUBLIC_URL: 'https://vault.example.com',
    SITE_CONTACT_EMAIL: 'sec@example.com',
    SHORTENER_URL: 'https://s.example.com/rest/v1/short-urls',
  });
  assert.equal(siteName(), 'Acme Vault');
  assert.equal(isWhitelabeled(), true);
  assert.equal(siteContact(), 'sec@example.com');
  assert.equal(siteHello(), 'hello@vault.example.com');
  assert.equal(brandText('Open on encrypt.click/u'), 'Open on vault.example.com/u');
  assert.equal(brandText('security@encrypt.click and l.encrypt.click'), 'sec@example.com and s.example.com');
  assert.equal(brandText('hello@encrypt.click'), 'hello@vault.example.com');
  assert.equal(brandText("encrypt.click's server"), "Acme Vault's server");

  const html = brandHtml(
    `<span>${PRODUCT_NAME}</span>` +
      `<title>Security | Encrypt.click</title>` +
      `<script>const k="encrypt.click/chat/v3"; const s="encrypt.click:alias:";</script>` +
      `<a href="https://encrypt.click/u">go</a>`,
  );
  assert.match(html, new RegExp(`<span>${PRODUCT_NAME}</span>`));
  assert.match(html, /<title>Security \| Acme Vault<\/title>/);
  assert.match(html, /encrypt\.click\/chat\/v3/);
  assert.match(html, /encrypt\.click:alias:/);
  assert.match(html, /https:\/\/vault\.example\.com\/u/);
  assert.equal(getTranslations('en')['meta.defaultTitle'], 'Acme Vault | Free private file sharing, chat and calls');
});

test('applySiteBrand rewrites HTML responses only when whitelabeled', async () => {
  setRuntimeEnv({ SITE_NAME: 'Ops Privacy', PUBLIC_URL: 'https://privacy.ops.test' });
  const plain = await applySiteBrand(new Response('<span>Encrypt.click</span> Hi Encrypt.click', {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  }));
  assert.equal(await plain.text(), '<span>Encrypt.click</span> Hi Ops Privacy');

  setRuntimeEnv({});
  const untouched = await applySiteBrand(new Response('Hi Encrypt.click', {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  }));
  assert.equal(await untouched.text(), 'Hi Encrypt.click');
});

test('rejects unsafe SITE_NAME values', () => {
  setRuntimeEnv({ SITE_NAME: '<script>x</script>' });
  assert.equal(siteName(), PRODUCT_NAME);
  setRuntimeEnv({ SITE_NAME: 'a'.repeat(80) });
  assert.equal(siteName(), PRODUCT_NAME);
});

test('`$` sequences in configured values are inserted literally', () => {
  const hello = "o$'neil@example.com";
  const contact = 'a$&b$`c$$d@example.com';
  setRuntimeEnv({ SITE_NAME: 'Cash$$ Vault', PUBLIC_URL: 'https://vault.example.com', SITE_HELLO_EMAIL: hello, SITE_CONTACT_EMAIL: contact });
  assert.equal(siteHello(), hello);
  assert.equal(siteContact(), contact);
  assert.equal(brandText('<a>hello@encrypt.click</a> tail'), `<a>${hello}</a> tail`);
  assert.equal(brandText('head security@encrypt.click and mail@encrypt.click tail'), `head ${contact} and ${contact} tail`);
  assert.equal(brandText("Encrypt.click, encrypt.click's, encrypt.click"), "Cash$$ Vault, Cash$$ Vault's, Cash$$ Vault");
  assert.equal(
    brandHtml('<footer><a href="mailto:hello@encrypt.click">Encrypt.click</a></footer>'),
    `<footer><a href="mailto:${hello}">${PRODUCT_NAME}</a></footer>`,
  );
});

test('inserted contacts, hosts and names survive the pass and a second one', () => {
  const source = 'Mail security@encrypt.click. Or hello@encrypt.click, see encrypt.click/u and https://encrypt.click/u on Encrypt.click.';
  const cases: [Record<string, string>, string][] = [
    [{ SITE_NAME: 'Acme' }, 'Mail security@encrypt.click. Or hello@encrypt.click, see encrypt.click/u and https://encrypt.click/u on Acme.'],
    [{ SITE_NAME: 'Acme', PUBLIC_URL: 'https://my-encrypt.click' }, 'Mail security@my-encrypt.click. Or hello@my-encrypt.click, see my-encrypt.click/u and https://my-encrypt.click/u on Acme.'],
    [{ SITE_NAME: 'Acme', DOMAIN: 'encrypt.click.example.org' }, 'Mail security@encrypt.click.example.org. Or hello@encrypt.click.example.org, see encrypt.click.example.org/u and https://encrypt.click.example.org/u on Acme.'],
    [{ SITE_NAME: 'Encrypt.click EU', PUBLIC_URL: 'https://eu.encrypt.click', SITE_CONTACT_EMAIL: 'ops@encrypt.click' }, 'Mail ops@encrypt.click. Or hello@eu.encrypt.click, see eu.encrypt.click/u and https://eu.encrypt.click/u on Encrypt.click EU.'],
  ];
  for (const [env, expected] of cases) {
    setRuntimeEnv(env);
    assert.equal(brandText(source), expected);
    assert.equal(brandText(brandText(source)), expected);
    assert.equal(brandHtml(source), expected);
    assert.equal(brandHtml(brandText(source)), expected);
  }
});

test('page metadata and the footer link keep whole addresses', () => {
  setRuntimeEnv({ SITE_NAME: 'Acme', PUBLIC_URL: 'https://my-encrypt.click' });
  assert.equal(
    brandHtml('<link rel="canonical" href="https://encrypt.click/u"><meta content="https://Encrypt.click/u"><a href="mailto:hello@encrypt.click">x</a>'),
    '<link rel="canonical" href="https://my-encrypt.click/u"><meta content="https://my-encrypt.click/u"><a href="mailto:hello@my-encrypt.click">x</a>',
  );
});

test('security.txt and llms.txt name the configured site and stay as shipped on the official one', async () => {
  const files = ['/security.txt', '/.well-known/security.txt', '/llms.txt'];
  const shipped = (path: string) => readFileSync(new URL(`../public${path}`, import.meta.url), 'utf8');
  const served = async (path: string) => (await createApp({ env: {} } as Platform).fetch(
    new Request(`https://vault.example.com${path}`),
    async () => new Response(shipped(path), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }),
  )).text();
  setRuntimeEnv({});
  for (const path of files) assert.equal(await served(path), shipped(path));

  setRuntimeEnv({ SITE_NAME: 'Acme Vault', PUBLIC_URL: 'https://vault.example.com', SITE_CONTACT_EMAIL: 'sec@example.com', SITE_HELLO_EMAIL: 'hi@example.com' });
  for (const path of files) {
    const text = await served(path);
    assert.doesNotMatch(text, /encrypt\.click/i);
    assert.match(text, /sec@example\.com/);
    assert.match(text, /https:\/\/vault\.example\.com\/\.well-known\/security\.txt/);
  }
  assert.match(await served('/security.txt'), /^Contact: mailto:sec@example\.com\r?$/m);
  assert.match(await served('/llms.txt'), /hi@example\.com/);

  const runFirst = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8').match(/^run_worker_first\s*=\s*\[([^\]]*)\]/m)![1];
  for (const path of files) assert.ok(runFirst.includes(`"${path}"`), path);
});
