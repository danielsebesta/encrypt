import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSecretValue, splitLinks } from '../src/lib/messageLinks';

const links = (message: string) => splitLinks(message).filter((part) => part.href).map((part) => part.text);

test('the parts of a message put together are the message, letter for letter', () => {
  for (const message of ['', 'no link', 'https://a.example', 'see (https://a.example/x_(y)), then\n\nhttp://b.example/?q=1&r=2.', '  *stars* https://a.example/*  ', 'https://', 'https://bank.example@evil.example/x and more']) {
    assert.equal(splitLinks(message).map((part) => part.text).join(''), message);
  }
});

test('an address ends where the sentence goes on', () => {
  assert.deepEqual(links('Go to https://a.example/path. Or (https://b.example)!'), ['https://a.example/path', 'https://b.example']);
  assert.deepEqual(links('https://en.example/wiki/Key_(lock)'), ['https://en.example/wiki/Key_(lock)']);
  assert.deepEqual(links('“https://a.example/x”'), ['https://a.example/x']);
});

test('only an address that opens what it shows becomes a link', () => {
  for (const message of ['javascript:alert(1)', 'data:text/html,x', 'ftp://a.example', 'https://bank.example@evil.example/login', 'https://u:p@evil.example', 'https://']) assert.deepEqual(links(message), [], message);
});

test('a long message is split without going over it again and again', () => {
  const started = performance.now();
  splitLinks(`https://a.example/${')'.repeat(200_000)} ${'https://a.example '.repeat(10_000)}`);
  splitLinks(`https://a.example/${')'.repeat(2000)} `.repeat(50));
  assert.ok(performance.now() - started < 2000);
});

test('a password is set as a value, words and addresses as text', () => {
  for (const value of ['q7!Vd92mX#tLr0', 'marble-canyon-seven', ' 48213 ', 'a1']) assert.ok(isSecretValue(value), value);
  for (const text of ['Ahoj!', 'Dobře', 'two words', 'https://a.example/x1', '', '👋', '...']) assert.ok(!isSecretValue(text), text);
});
