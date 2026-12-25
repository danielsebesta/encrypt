import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/components/tools/ChatRoom.svelte', 'utf8');

test('lists handed to the member and call views are rebuilt from copies, so a changed entry is drawn again', () => {
  const assigned = [...source.matchAll(/\b(memberList|callPeers) = ([^;\n]+);/g)].map((match) => match[2].trim()).filter((value) => value !== '[]');
  assert.ok(assigned.length >= 5);
  for (const value of assigned) assert.match(value, /=> \(\{ \.\.\.\w+ \}\)\)$/, value);
});

test('the board hands its member list over as copies, because it changes the entries in place', () => {
  const board = readFileSync('src/components/tools/Whiteboard.svelte', 'utf8');
  assert.match(board, /<BoardPeople\b[^]*?members=\{memberList\.map\(\(m\) => \(\{ \.\.\.m \}\)\)\}/);
});
