import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ROOTS = ['src', 'party', 'workers', 'scripts', 'tests', 'public'];
const TEXT = /\.(ts|mts|mjs|js|svelte|astro|css|json|md|txt|html|xml)$/;

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') yield* files(full); }
    else if (TEXT.test(entry.name)) yield full;
  }
}

// Git treats a file with a NUL byte as binary, so changes to it would not show up in review.
test('source files contain no NUL bytes', () => {
  const offenders = ROOTS.flatMap(root => [...files(root)]).filter(file => readFileSync(file).includes(0));
  assert.deepEqual(offenders, []);
});
