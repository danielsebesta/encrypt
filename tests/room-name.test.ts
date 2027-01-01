import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeRoomId } from '../src/lib/roomName';

test('a room name is lowercased, loses its diacritics and gets dashes for spaces', () => {
  assert.equal(sanitizeRoomId('Čajový dýchánek'), 'cajovy-dychanek');
  assert.equal(sanitizeRoomId('Straße 7!'), 'strasse-7');
});

test('repeated dashes collapse into one', () => {
  assert.equal(sanitizeRoomId('tea -- party'), 'tea-party');
});

test('leading and trailing dashes go away only when the name is final', () => {
  assert.equal(sanitizeRoomId(' tea party '), '-tea-party-');
  assert.equal(sanitizeRoomId(' tea party ', true), 'tea-party');
});

test('a room name is at most 48 characters', () => {
  assert.equal(sanitizeRoomId('a'.repeat(60)), 'a'.repeat(48));
  assert.equal(sanitizeRoomId('ß'.repeat(30), true), 's'.repeat(48));
});
