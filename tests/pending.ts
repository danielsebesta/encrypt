import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const FILE = 'tests/pending.json';
const root = new URL('..', import.meta.url);
export const pending: Record<string, number> = JSON.parse(readFileSync(new URL(FILE, root), 'utf8'));

/** The parts every screen is built from. They are never on the list. */
export const SHARED_FILES = /^src\/(?:styles\/|locales\/|components\/(?:ui\/|Modal\.svelte|CopyButton\.svelte|PassphraseField\.svelte|PasswordChecklist\.svelte|ProgressPulse\.svelte|Icon\.(?:astro|svelte)|share\/ShareLinkFacts\.svelte|tools\/(?:ToolResult\.svelte|ToolStatus\.svelte|dropFiles\.ts))|lib\/(?:motion|plural|when)\.ts)/;

export const GUARDS = ['button-class', 'duration', 'ellipsis', 'font-shorthand', 'font-size', 'font-weight', 'generic-error', 'hover', 'password-reason', 'plain-field', 'radius', 'reduced-motion', 'required-mark', 'spacing'];

/**
 * Compares what a guard found (file to places) with the files still waiting in tests/pending.json, where the number is
 * the most a file may have. Fewer passes, so several people can clean one large file; none at all means the entry goes.
 */
export function assertPending(guard: string, found: Record<string, string[]>, advice: string) {
  assert.ok(GUARDS.includes(guard), `add ${guard} to GUARDS`);
  if (process.env.PENDING_DUMP) for (const [p, places] of Object.entries(found)) appendFileSync(process.env.PENDING_DUMP, `${JSON.stringify([guard, p, places])}\n`);
  const problems: string[] = [];
  for (const [path, places] of Object.entries(found)) {
    const allowed = pending[`${guard} ${path}`] ?? 0;
    if (places.length > allowed) problems.push(`${path}: ${places.length} found, ${allowed} allowed\n    ${places.join('\n    ')}`);
  }
  for (const key of Object.keys(pending)) {
    const [name, path] = key.split(' ');
    if (name !== guard || found[path]?.length) continue;
    problems.push(existsSync(new URL(path, root)) ? `${path} is clean: delete the entry "${key}" from ${FILE}` : `${path} no longer exists: delete the entry "${key}" from ${FILE}`);
  }
  assert.equal(problems.length, 0, `${guard}: ${advice}\n  ${problems.join('\n  ')}`);
}
