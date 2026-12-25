import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readInvite } from '../src/lib/inviteLink';
import { withRoomKey } from '../src/lib/roomLinkKey';
import { inviteText } from '../src/lib/inviteText';
import { validRoomId } from '../src/lib/roomVault';

const HOST = 'x.test';
const SECRET = 'Bone-Calm-12Dust';

test('a pasted link names its room, whichever page it leads to', () => {
  const chat = { kind: 'chat', roomId: 'sunny-pier-24', password: '' };
  for (const link of ['https://x.test/chat/sunny-pier-24', 'https://x.test/cs/chat/sunny-pier-24/', 'https://x.test/app?room=sunny-pier-24', 'https://x.test/de/app?room=sunny-pier-24&kind=chat', 'x.test/chat/sunny-pier-24']) {
    assert.deepEqual(readInvite(link, HOST), chat, link);
    assert.deepEqual(readInvite(withRoomKey(link, SECRET), HOST), { ...chat, password: SECRET }, `${link} with its password`);
  }
  for (const link of ['https://x.test/whiteboard/plan', 'https://x.test/app?room=plan&kind=whiteboard']) assert.deepEqual(readInvite(link, HOST), { kind: 'whiteboard', roomId: 'plan', password: '' });
});

test('the whole invite can be pasted, also after a field has taken its line breaks out', () => {
  const dict = JSON.parse(readFileSync(new URL('../src/locales/en.json', import.meta.url), 'utf8')) as Record<string, string>;
  const words = inviteText(dict, 'chat', withRoomKey('https://x.test/chat/sunny-pier-24', SECRET));
  for (const text of [words, words.replace(/\n/g, ''), `(${withRoomKey('https://x.test/chat/sunny-pier-24', SECRET)}).`]) {
    assert.deepEqual(readInvite(text, HOST), { kind: 'chat', roomId: 'sunny-pier-24', password: SECRET }, text);
  }
});

test('a name is not a link, and a link to something else is not taken for a room here', () => {
  for (const name of ['', 'sunny-pier-24', 'Our summer plans', 'chat/sunny']) assert.equal(readInvite(name, HOST), null, name);
  for (const link of ['https://other.test/chat/sunny-pier-24', 'https://x.test/u#abc', 'https://x.test/chat', 'https://x.test/app', 'https://x.test/chat/a%20b', 'https://x.test/app?room=a&kind=other', 'https://x.test.evil/chat/a']) {
    assert.equal(readInvite(link, HOST), 'elsewhere', link);
  }
});

test('a room name from a link passes the same check as a saved one', () => {
  for (const id of ['a', 'A_b-9', 'x'.repeat(64), 'x'.repeat(65)]) assert.equal(typeof readInvite(`https://x.test/chat/${id}`, HOST) === 'object', validRoomId(id), id);
});
