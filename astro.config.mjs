// @ts-check
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, passthroughImageService } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import svelte from '@astrojs/svelte';
import cloudflare from '@astrojs/cloudflare';
import { getAdapter as nodeAdapter } from '@astrojs/node';

const root = fileURLToPath(new URL('.', import.meta.url)).replace(/\\/g, '/');
const localOnly = ['.claude', '.agents', '.dev-up', '.partykit', '.wrangler', 'data', 'dist'].map(dir => `${root}${dir}/**`);

const git = (/** @type {string} */ args) => {
  try { return execSync(`git ${args}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { return ''; }
};
const commit = git('rev-parse HEAD') || process.env.BUILD_COMMIT_SHA || process.env.GITHUB_SHA || 'dev';
const committedAt = (() => {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch && /^\d+$/.test(epoch)) return new Date(Number(epoch) * 1000).toISOString();
  const iso = git('show -s --format=%cI HEAD');
  return iso ? new Date(iso).toISOString() : '';
})();

// Astro invents a random key on every build to encrypt server-island props, which this site does not use. A fixed one keeps the output reproducible.
process.env.ASTRO_KEY ||= createHash('sha256').update('encrypt.click/astro-key').digest('base64');

// Server code reads config through process.env; dev has no other way to receive .env values.
if (existsSync('.env')) process.loadEnvFile('.env');

const target = process.env.DEPLOY_TARGET || 'cloudflare';
if (target !== 'cloudflare' && target !== 'node') throw new Error(`Unknown DEPLOY_TARGET "${target}"`);

/** @type {import('astro').AstroIntegration} */
const node = {
  name: 'encrypt-click-node',
  hooks: {
    'astro:config:done': ({ setAdapter }) => setAdapter({
      ...nodeAdapter({ staticHeaders: false }),
      serverEntrypoint: fileURLToPath(new URL('./src/adapters/node/astro-entry.ts', import.meta.url)),
      previewEntrypoint: undefined,
    }),
  },
};

export default defineConfig({
  output: 'static',
  session: false,
  adapter: target === 'node' ? node : cloudflare({ imageService: 'passthrough' }),
  ...(target === 'node' ? { image: { service: passthroughImageService() } } : {}),
  build: { inlineStylesheets: 'always' },
  devToolbar: { enabled: process.env.ASTRO_SCREENSHOTS !== '1' },

  server: {
    allowedHosts: [],
  },

  vite: {
    define: { __APP_COMMIT__: JSON.stringify(commit), __APP_DATE__: JSON.stringify(committedAt) },
    plugins: [
      tailwindcss(),
    ],
    server: {
      allowedHosts: [],
      fs: {
        deny: [
          '.env', '.env.*', '.dev.vars', '.dev.vars.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
          '**/*.log', ...localOnly,
        ],
      },
    },
    ...(target === 'node' ? { environments: { ssr: { resolve: { noExternal: true } }, prerender: { resolve: { noExternal: true } } } } : {}),
    optimizeDeps: {
      include: ['lz-string', 'tlock-js'],
      exclude: [
        'svelte',
        'svelte/internal',
        'svelte/internal/client',
      ],
    },
    resolve: {
      dedupe: ['svelte']
    }
  },

  integrations: [svelte()],

  i18n: {
    locales: ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl'],
    defaultLocale: 'en',
    routing: {
      prefixDefaultLocale: false,
      fallbackType: 'rewrite'
    },
    fallback: {
      cs: 'en',
      de: 'en',
      es: 'en',
      fr: 'en',
      sk: 'en',
      pl: 'en'
    }
  }
});
