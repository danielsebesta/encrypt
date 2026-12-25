import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const en: Record<string, string> = JSON.parse(readFileSync('src/locales/en.json', 'utf8'));
const strings = (text: string) => [...text.matchAll(/'([^'\n]+)'/g)].map((m) => m[1]);

// Shown only inside /app, or read from the tool registry by the page itself.
const ELSEWHERE = /^(?:app\.files\.choose$|nav\.)/;

/** Every UI key that a component, or anything it imports, spells out. */
function usedKeys(entry: string): Set<string> {
  const keys = new Set<string>();
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const value of strings(text)) if (Object.hasOwn(en, value)) keys.add(value);
    for (const [, path] of text.matchAll(/(?:from|import\()\s*['"](\.[^'"]+)['"]/g)) {
      const target = join(dirname(file), path);
      const found = [target, `${target}.ts`].find((p) => /\.(svelte|ts)$/.test(p) && existsSync(p));
      if (found) queue.push(found);
    }
  }
  return keys;
}

const pages = readdirSync('src/pages', { recursive: true, encoding: 'utf8' }).filter((p) => p.endsWith('.astro')).map((p) => join('src/pages', p));

test('a page hands every interactive component all the texts it uses', () => {
  let checked = 0;
  const missing: string[] = [];
  for (const page of pages) {
    const text = readFileSync(page, 'utf8');
    const dicts = new Map([...text.matchAll(/const (\w+) = pickDict\(\s*\w+,\s*(\[[^\]]*\])(?:,\s*(\[[^\]]*\]))?/g)].map((m) => [m[1], { prefixes: strings(m[2]), keys: strings(m[3] ?? '') }]));
    for (const [, name, attributes] of text.matchAll(/<([A-Z]\w+)\s([^>]*client:[^>]*)>/g)) {
      const dict = dicts.get(attributes.match(/dict=\{(\w+)\}/)?.[1] ?? (/\{dict\}/.test(attributes) ? 'dict' : ''));
      const path = text.match(new RegExp(`import ${name} from '([^']+\\.svelte)'`))?.[1];
      if (!dict || !path) continue;
      checked++;
      for (const key of usedKeys(join(dirname(page), path))) {
        if (!ELSEWHERE.test(key) && !dict.keys.includes(key) && !dict.prefixes.some((prefix) => key === prefix || key.startsWith(`${prefix}.`))) missing.push(`${page} <${name}>: ${key}`);
      }
    }
  }
  assert.ok(checked >= 3, `only ${checked} components checked`);
  assert.deepEqual(missing, []);
});

test('the screen outside a room finds its texts in the namespace of its page', () => {
  const gate = readFileSync('src/components/tools/RoomGate.svelte', 'utf8');
  assert.match(gate, /const texts = \$derived\(kind === 'chat' \? 'chat' : 'whiteboard'\);/);
  const chatOnly = /^(typePassword|unsupported\w*|inviteCard\.\w+|tryAgain|configChanged\w*)$/;
  for (const [namespace, page] of [['chat', 'chat'], ['whiteboard', 'whiteboard']] as const) {
    const names = [...gate.matchAll(/`\$\{texts\}\.([\w.]+)`/g)].map((m) => m[1]);
    const keys = names.filter((name) => namespace === 'chat' || !chatOnly.test(name)).map((name) => `${namespace}.${name}`);
    assert.ok(keys.length >= 9);
    for (const key of keys) assert.ok(Object.hasOwn(en, key), key);
    assert.match(readFileSync(`src/pages/${page}/[id].astro`, 'utf8'), new RegExp(`pickDict\\(dict, \\[[^\\]]*'${namespace}'`));
  }
});
