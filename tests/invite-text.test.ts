import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inviteText } from '../src/lib/inviteText';

const LOCALES = ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl'] as const;
const dict = (locale: string) => JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;

test('an invite greets in the chosen language and ends with the link on its own line', () => {
  const link = 'https://x.test/chat/room#pw=abc';
  const seen = new Set<string>();
  for (const locale of LOCALES) {
    for (const kind of ['chat', 'call', 'board'] as const) {
      const lines = inviteText(dict(locale), kind, link).split('\n');
      assert.equal(lines.at(-1), link);
      assert.equal(lines.at(-2), '');
      assert.ok(lines[0].length > 20 && lines[0].length <= 220, `${locale} ${kind}: ${lines[0].length}`);
      seen.add(lines[0]);
    }
  }
  assert.equal(seen.size, LOCALES.length * 3, 'every language and kind has its own text');
});

test('an invite without the password says that one is coming', () => {
  for (const locale of LOCALES) {
    const copy = dict(locale);
    assert.ok(inviteText(copy, 'board', 'https://x.test/w', true).includes(copy['common.invite.password']));
    assert.ok(!inviteText(copy, 'board', 'https://x.test/w').includes(copy['common.invite.password']));
  }
});

test('the call invite names the button the guest will really see', () => {
  for (const locale of LOCALES) {
    const copy = dict(locale);
    assert.ok(copy['common.invite.call'].includes(copy['chat.callJoin']), `${locale}: ${copy['chat.callJoin']}`);
  }
});
