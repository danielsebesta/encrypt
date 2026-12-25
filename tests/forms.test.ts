import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.svelte')) out.push(full);
  }
  return out;
}

const components = walk(join(root, 'src/components')).map((full) => ({
  path: relative(root, full).split(sep).join('/'),
  text: readFileSync(full, 'utf8'),
}));

test('every form that creates a password shows the live PasswordChecklist', () => {
  const creators = components.filter((file) => (file.text.match(/<PassphraseField\b[^>]*>/g) ?? []).some((tag) => !tag.includes('mode="enter"')));
  assert.ok(creators.length >= 7, 'expected the share form, both room wizards and the four tools');
  for (const file of creators) {
    assert.match(file.text, /<PasswordChecklist\b/, `${file.path} lets people choose a password without the checklist`);
    for (const tag of file.text.match(/<PasswordChecklist\b[^>]*\/>/g) ?? []) {
      assert.match(tag, /\binvalid=\{/, `${file.path}: the checklist must turn unmet rules danger after a refused submit`);
      assert.match(tag, /\{dict\}/, `${file.path}: the checklist needs dict for the met / not met state`);
    }
  }
  const app = read('src/components/app/MobileApp.svelte');
  assert.match(app, /<PasswordChecklist id="app-new-pw-rules"[^>]*invalid=\{newPwInvalid\}/, '/app new room shows the checklist');
  assert.match(app, /aria-describedby=\{newPwInvalid \? 'app-new-pw-error app-new-pw-rules' : 'app-new-pw-rules'\}/);
  const board = read('src/components/tools/board/BoardMenu.svelte');
  assert.match(board, /<PasswordChecklist id="wb-backup-rules"/, 'encrypted board export shows whether both passwords match');
  assert.match(board, /<PasswordChecklist id="wb-backup-pw-rules"[^>]*rules=\{backupPasswordRules\}[^>]*invalid=\{!!backupPasswordError\}/, 'encrypted board export shows the password rules');
  assert.match(read('src/components/tools/Whiteboard.svelte'), /\{backupPasswordRules\}\s*\{backupPasswordError\}\s*\{backupRules\}\s*\{backupConfirmError\}/);
  assert.match(app, /<PasswordChecklist id="app-vault-export-rules"[^>]*invalid=\{!!vaultExportPwError\}/, 'saved rooms export shows the password rules');
  assert.match(app, /aria-describedby=\{vaultExportPwError \? 'app-vault-export-error app-vault-export-rules' : 'app-vault-export-rules'\}/);
});

test('a password checklist names each rule state in its text, without a live region', () => {
  const list = read('src/components/PasswordChecklist.svelte');
  assert.match(list, /common\.rule\.met/);
  assert.match(list, /common\.rule\.unmet/);
  assert.match(list, /common\.rule\.recommended/);
  assert.doesNotMatch(list, /aria-live|role="(?:status|alert)"/);
  assert.match(list, /rule\.ok \? 'check' : failed \? 'x' : 'circle'/);
  assert.match(list, /invalid && !rule\.ok && !rule\.recommended/, 'advice never turns danger');
});

test('rules a form does not enforce are marked recommended, enforced ones are not', () => {
  const share = read('src/components/tools/ShareForm.svelte') + read('src/components/share/ShareSettings.svelte');
  assert.doesNotMatch(share, /recommended: true/, 'the share form refuses weak passwords, so every rule is required');
  for (const path of ['ChatCipher', 'PhotoCipher', 'Steganography', 'TimeCapsule'].map((n) => `src/components/tools/${n}.svelte`)) {
    const text = read(path);
    assert.match(text, /passwordLongEnough\(/, `${path} enforces the length rule`);
    assert.match(text, /common\.passwordRuleLength'\) \}/, `${path}: the length rule is required`);
    assert.match(text, /common\.passwordRuleVariety'\), recommended: true/, `${path}: variety is advice only`);
  }
});

test('every form that creates a password offers the same way past the rules, once a weak one is typed', () => {
  const list = read('src/components/PasswordChecklist.svelte');
  assert.match(list, /offerWeak = \$derived\(filled && unmet\)/);
  assert.match(list, /common\.weakOk\.warning/);
  assert.match(list, /ignoreRules\(on\)/, 'the choice is remembered');
  for (const path of ['tools/ChatCreate', 'tools/WhiteboardCreate', 'app/MobileApp']) assert.match(read(`src/components/${path}.svelte`), /<PasswordChecklist[^>]* room \/>/, `${path} says that name and password are the key`);
  for (const file of components) {
    for (const tag of (file.text.match(/<PasswordChecklist\b[^>]*\/>/g) ?? []).filter((found) => !found.includes('id="wb-backup-rules"'))) assert.match(tag, /filled=\{!!.*(?:password=\{\w+\}|\{password\}).*bind:weakOk/, file.path);
    assert.doesNotMatch(file.text, /weakOk = \$?(?:state\()?true|WeakOk = \$?(?:state\()?true/, `${file.path}: the rules apply until the user opts out`);
  }
});

test('every form that creates a room refuses a weak password', () => {
  for (const path of ['tools/ChatCreate', 'tools/WhiteboardCreate', 'app/MobileApp'].map((n) => `src/components/${n}.svelte`)) {
    const text = read(path);
    assert.match(text, /roomPasswordOk\(/, `${path} enforces every room password rule`);
    assert.doesNotMatch(text, /passwordLongEnough\(/, `${path}: length alone must not create a room`);
    assert.doesNotMatch(text, /recommended: true/, `${path}: every rule is required`);
  }
  const board = read('src/components/tools/Whiteboard.svelte');
  assert.match(board, /canCreate = roomPasswordOk\(pwd, roomId\)/, 'a board opens as new only for a strong password');
});

test('field errors are visible, sit under their control and are linked to it', () => {
  for (const file of components) {
    for (const match of file.text.matchAll(/<p id="([^"{]+)" class="field-error"/g)) {
      const id = match[1];
      assert.ok(
        new RegExp(`(?:aria-)?describedby=\\{?[^\\n]*${id}`).test(file.text),
        `${file.path}: #${id} is not referenced by aria-describedby`,
      );
    }
    assert.doesNotMatch(file.text, /id="[^"]*-error" class="sr-only"/, `${file.path}: a field error must be visible, not only announced`);
  }
  const field = read('src/components/ui/Field.svelte');
  assert.ok(field.indexOf('class="field-error"') < field.indexOf('class="hint"'), 'Field renders the error directly under the control');
  assert.match(field, /'aria-invalid': error \? 'true' : undefined/);
  assert.match(field, /\[error && errorId, showHint && hintId\]/);
  assert.match(field, /showHint = \$derived\(!!hint && \(!error \|\| keepHint\)\)/, 'the error takes the place of the hint');
  assert.doesNotMatch(field, /label__required/, 'only optional fields are marked');
});

test('validation forms re-check live after the first submit instead of on the first keystroke', () => {
  const checks: [string, RegExp][] = [
    ['src/components/tools/ShareForm.svelte', /\$: passwordError = attempted \?/],
    ['src/components/tools/ShareForm.svelte', /\$: unlockError = attempted \?/],
    ['src/components/tools/ChatCreate.svelte', /\$: roomError = roomAttempted &&/],
    ['src/components/tools/ChatCreate.svelte', /\$: passwordError = passwordAttempted &&/],
    ['src/components/tools/WhiteboardCreate.svelte', /\$: passwordError = attempted &&/],
    ['src/components/tools/TimeCapsule.svelte', /\$: dateError = attempted \?/],
    ['src/components/tools/Whiteboard.svelte', /\$: backupConfirmError = backupAttempted &&/],
    ['src/components/app/MobileApp.svelte', /const newPwInvalid = \$derived\(newRoomAttempted &&/],
    ['src/components/app/MobileApp.svelte', /const vaultExportPwError = \$derived\(!vaultExportAttempted \?/],
    ['src/components/app/MobileApp.svelte', /const joinIdError = \$derived\(joinAttempted &&/],
  ];
  for (const [path, pattern] of checks) assert.match(read(path), pattern, path);
  const app = read('src/components/app/MobileApp.svelte');
  assert.doesNotMatch(app, /canCreateRoom|disabled=\{!joinRoomId/, 'submit stays enabled so a refused submit can point at the field');
  assert.match(app, /focusFirstInvalid\(document\.querySelector\('\[data-app-overlay="newRoom"\]'\)\)/);
  assert.match(app, /focusFirstInvalid\(document\.querySelector\('\[data-app-overlay="join"\]'\)\)/);
});

test('every locale has the checklist strings', () => {
  for (const locale of ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl']) {
    const dict = JSON.parse(read(`src/locales/${locale}.json`)) as Record<string, string>;
    for (const key of ['common.rule.recommended', 'common.passwordRuleMatch', 'app.join.idRequired', 'common.passwordRules']) {
      assert.ok(dict[key], `${locale} is missing ${key}`);
    }
  }
});

test('a password we made is readable, a typed one is hidden, an existing one starts hidden', () => {
  const field = read('src/components/PassphraseField.svelte');
  assert.match(field, /const made = !!next && !typing && mode === 'new';/);
  assert.match(field, /function write\(next: string\) \{[^}]*typing = true;/, 'typing is noted before the value changes, not in the later input event');
  assert.match(field, /if \(mode === 'enter'\) revealed = false;/, 'an entered password is hidden again when the form is sent');
  assert.doesNotMatch(field, /memory\.set\(id, \{[^}]*value[,:} ](?!\))/, 'the module remembers a check number, never the password');
});

test('the strength line owns the id the field points at and carries the reason of a refusal', () => {
  const list = read('src/components/PasswordChecklist.svelte');
  assert.match(list, /<div \{id\} class="strength__about">[\s\S]*\{#if reason\}\s*<p class="field-error strength__text">\{reason\}<\/p>/);
  assert.match(list, /strengthStep\(password\)/);
});
