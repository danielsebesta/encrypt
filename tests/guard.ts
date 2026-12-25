import assert from 'node:assert/strict';

/** `found` holds the places that break a rule, by file. */
export function assertNone(found: Record<string, string[]>, advice: string) {
  const places = Object.entries(found).filter(([, at]) => at.length).map(([path, at]) => `${path}\n    ${at.join('\n    ')}`);
  assert.equal(places.length, 0, `${advice}\n  ${places.join('\n  ')}`);
}
