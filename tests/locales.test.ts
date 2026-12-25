import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dict = (locale: string) => JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;

const LOCALES = ['cs', 'sk', 'de', 'es', 'fr', 'pl'] as const;

const ALLOW_SAME_AS_EN = new Set([
  'install.android.title',
  'install.guide.device.androidSamsung',
  'install.guide.device.androidFirefox',
  'common.optional',
  'emoji.label',
  'app.settings.seed.orange',
  'app.settings.app',
  'app.settings.designIos',
  'app.settings.designMaterial',
  'app.tab.chats',
  'chat.about.2.title',
  'chat.alias.format',
  'chat.onceBlurVoice',
  'chat.onceBlurFile',
  'chat.onceBlurText',
  'chat.callMicrophone',
  'chat.callParticipants',
  'chat.callRelay',
  'chat.callRelayHost',
  'chat.callRelayTransport',
  'chat.chip.online',
  'chat.membersOnline',
  'chat.voicePause',
  'chat.whiteboardTitle',
  'common.send.link',
  'common.receipt.message',
  'common.transfer.indeterminate',
  'common.transfer.offline',
  'integrity.repoLabel',
  'landing.try.tab.chat',
  'landing.try.tab.whiteboard',
  'nav.chat',
  'nav.menu',
  'nav.whiteboard',
  'chat.inviteCard.link',
  'rooms.kind.chat',
  'rooms.kind.whiteboard',
  'tools.chatCipher.inputText',
  'tools.timeCapsule.decryptedMessage',
  'tools.timeCapsule.message',
  'tools.timeCapsule.utc',
  'tools.shareForm.confirm.swissTransfer',
  'tools.shareForm.firstPartyUpload',
  'tools.shareForm.messageLabel',
  'whiteboard.canvasRole',
  'whiteboard.chat',
  'whiteboard.chatPlaceholder',
  'whiteboard.color',
  'whiteboard.colors.orange',
  'whiteboard.colors.violet',
  'whiteboard.geo.ellipse',
  'whiteboard.geo.rectangle',
  'whiteboard.geo.triangle',
  'whiteboard.tool.text',
  'whiteboard.zoom',
]);

function mayMatchEnglish(key: string): boolean {
  if (ALLOW_SAME_AS_EN.has(key)) return true;
  if (key.startsWith('chat.alias.adj.') || key.startsWith('chat.alias.animal.')) return true;
  return false;
}

test('every locale carries exactly the English keys with the same placeholders', () => {
  const en = dict('en');
  for (const locale of LOCALES) {
    const other = dict(locale);
    assert.deepEqual(Object.keys(other).sort(), Object.keys(en).sort(), locale);
    for (const [key, value] of Object.entries(en)) {
      const placeholders = (text: string) => (text.match(/\{[a-zA-Z]+\}/g) ?? []).sort();
      assert.deepEqual(placeholders(other[key]), placeholders(value), `${locale} ${key}`);
      assert.ok(other[key].trim().length > 0, `${locale} ${key} is empty`);
    }
  }
});

test('non-English locales do not leave UI strings as English (allowlist for brands/loanwords)', () => {
  const en = dict('en');
  for (const locale of LOCALES) {
    const other = dict(locale);
    const leftovers: string[] = [];
    for (const [key, value] of Object.entries(en)) {
      if (other[key] !== value) continue;
      if (mayMatchEnglish(key)) continue;
      if (value.length <= 3) continue;
      if (!/[A-Za-z]{3,}/.test(value)) continue;
      leftovers.push(key);
    }
    assert.deepEqual(leftovers, [], `${locale} still matches English for: ${leftovers.join(', ')}`);
  }
});

test('texts use the ellipsis character, the curly apostrophe and no dash between clauses', () => {
  const problems: string[] = [];
  for (const locale of ['en', ...LOCALES]) {
    for (const [key, value] of Object.entries(dict(locale))) {
      for (const [what, pattern] of [['three dots, write …', /\.\.\./], ['straight apostrophe, write ’', /\p{L}'\p{L}/u], ['dash, write a full stop or a comma', /\s[–—]\s/]] as const) {
        if (pattern.test(value)) problems.push(`${locale} ${key}: ${what}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

const YOU = {
  cs: /(?<!\p{L})(?!\p{L}*roste(?!\p{L}))(?:vy|vás|vám|vámi|váš|vaš\p{L}+|(?:js|by|nej)ste|buďte|\p{L}+(?:jte|[ndtj]ěte|[jz]měte|zvěte|[ďťňžšřl]te|[aeiouyíá]vte|značte|chte|ste|erte|epte|ápte|šlete|berete|[řcžšdnj]ete|čtete|áte|íte))(?!\p{L})/giu,
  sk: /(?<!\p{L})(?!(?:inter|mag|kabi)nete(?!\p{L})|private(?!\p{L}))(?:vy|vás|vám|vami|váš(?:ho|mu)?|vaš\p{L}+|(?:by|nie )?ste|buďte|(?:ne)?(?:máte|viete|smiete)|\p{L}*(?:[ou]verte|dáte|voláte|čakáte|poznáte)(?<!mandáte)|\p{L}+(?:jte|[hkdpčsštz]nite|[sš]lite|jdite|[jz]mite|[zv]rite|zvite|užite|stite|[aeiou]čte|íšte|[ďťňžľ]te|[aiou]vte|úste|berte|merte|vorte|šlete|[cždjnš]ete|iate|elate|ľate|vate|ájate|[íý]tate|íte))(?!\p{L})/giu,
};
/** Here "you" is two people doing something together, or everybody in the room. */
const SEVERAL = new Set([
  'chat.about.8', 'chat.start.stay', 'chat.safetyNumberHint', 'whiteboard.safetyNumberHint', 'chat.pageSubtitle', 'landing.paths.whiteboard.text', 'whiteboard.meta.createDescription',
  'whiteboard.pageSubtitle', 'security.recipients.p4', 'keys.me.cardHint', 'keys.about.4', 'home.features.chat.2',
]);

test('Czech and Slovak speak to one person as a friend', () => {
  for (const [locale, formal, casual] of [
    ['cs', ['Přetáhněte', 'klepněte', 'vyberte', 'stiskněte', 'Zadejte', 'zkuste', 'pošlete', 'můžete', 'otevřete', 'zkontrolujte', 'napište', 'vložte', 'váš', 'vašeho', 'jste', 'Uložte', 'zvolte', 'máte', 'chcete',
      'Přejděte', 'Najděte', 'Potřebujete', 'Kopírujete', 'Šifrujete', 'Připojujete', 'Stisknete', 'Zapomenete', 'Dostanete', 'Píšete', 'Přijměte', 'Vezměte', 'Použijte', 'Nastavte', 'Změňte', 'Označte', 'Nechte', 'Čtěte', 'Pozvěte', 'Vyberete'], ['roste', 'poroste', 'vyroste', 'doroste', 'přečte', 'načte', 'ještě', 'místě', 'účte', 'delete', 'translate', 'tě', 'na světě', 'šestnácte', 'hesle', 'ale']],
    ['sk', ['Potiahnite', 'ťuknite', 'stlačte', 'vyberte', 'Zadajte', 'skúste', 'pošlite', 'môžete', 'otvorte', 'napíšte', 'váš', 'vášho', 'ste', 'máte', 'chcete',
      'Prejdite', 'Nájdite', 'Potrebujete', 'Používate', 'Zabudnete', 'Píšete', 'Kopírujete', 'Pozrite', 'Dostanete', 'Prijmite', 'Vezmite', 'Zdieľate', 'Pripájate', 'Zadáte', 'Povoľte', 'Použite', 'Nastavte', 'Zmeňte', 'Označte', 'Overte', 'Hľadáte', 'viete', 'balíte'],
    ['kvalite', 'exporte', 'importe', 'transporte', 'reporte', 'porte', 'alerte', 'koncerte', 'účte', 'internete', 'limite', 'komunite', 'priorite', 'integrite', 'kompatibilite', 'realite', 'anonymite', 'kredite', 'certifikáte', 'private', 'siete', 'ešte', 'karte', 'fronte', 'pamäte', 'univerzite', 'identite', 'formáte', 'chate', 'lište', 'návrate', 'minúte', 'projekte', 'texte', 'fragmente']],
  ] as const) {
    const found = (text: string) => text.match(YOU[locale]) ?? [];
    for (const word of formal) assert.equal(found(word).length, 1, `${locale}: ${word} is formal`);
    for (const word of casual) assert.equal(found(word).length, 0, `${locale}: ${word} is an ordinary word`);
    const problems = Object.entries(dict(locale)).filter(([key, value]) => !SEVERAL.has(key) && found(value).length).map(([key, value]) => `${key}: ${found(value).join(', ')}`);
    assert.deepEqual(problems, [], `${locale}: say "ty", or add the key to SEVERAL when the text means several people`);
  }
});
