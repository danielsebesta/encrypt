import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { roomPasswordOk } from '../src/lib/chatRoomSettings';
import { inviteText } from '../src/lib/inviteText';
import { takeRoomKeyFromHash, withRoomKey } from '../src/lib/roomLinkKey';
import { takeBoardPassword, takeInviteCopied } from '../src/lib/whiteboardSync';

const STRONG = 'Kx7!vQ2#mP9$wL4&tR8z';

function functions(path: string, names: string[], scope: Record<string, unknown>): Record<string, (...args: any[]) => any> {
  const text = readFileSync(new URL(`../src/components/${path}`, import.meta.url), 'utf8');
  const source = ts.createSourceFile('component.ts', /<script lang="ts">([\s\S]*?)<\/script>/.exec(text)![1], ts.ScriptTarget.ES2022, true);
  const code = source.statements.filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? '')).map((node) => node.getText(source));
  assert.equal(code.length, names.length, `${path} declares ${names.join(', ')}`);
  const js = ts.transpileModule(code.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function('scope', `with (scope) { {\n${js}\nreturn { ${names.join(', ')} };\n} }`)(scope);
}

test('saved rooms are exported only under a strong password or after opting out of the rules', async () => {
  for (const [typed, weakOk, sealed] of [
    ['', false, []], ['   ', true, []], ['a', false, []], ['aaaaaaaaaaaaaaaaaaaa', false, []], ['a', true, ['a']], [` ${STRONG} `, false, [STRONG]],
  ] as const) {
    const used: string[] = [];
    let refused = 0;
    const scope = {
      vaultExportBusy: false, vaultExportAttempted: false, vaultExportPw: typed, vaultExportWeakOk: weakOk, vaultExportOpen: true, locked: false, wiping: false,
      roomPasswordOk, encodeVaultBackup: async (password: string) => { used.push(password); return '{}'; },
      focusFirstInvalid: () => { refused++; }, consumeOverlayGuard() {}, showToast() {}, t: (_: unknown, key: string) => key, dict: {},
      document: { querySelector: () => null, createElement: () => ({ click() {} }) }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    };
    await functions('app/MobileApp.svelte', ['handleVaultExport'], scope).handleVaultExport();
    assert.deepEqual(used, sealed, JSON.stringify([typed, weakOk]));
    assert.equal(refused, sealed.length ? 0 : 1);
    assert.equal(scope.vaultExportOpen, !sealed.length, 'a refused export keeps the dialog open');
    assert.equal(scope.vaultExportAttempted, !sealed.length, 'the emptied field shows no error while the dialog closes');
  }
});

test('emptying the export password always forgets that it was submitted', () => {
  const app = readFileSync(new URL('../src/components/app/MobileApp.svelte', import.meta.url), 'utf8');
  const cleared = app.match(/vaultExportPw = '';/g)!.length;
  assert.equal(app.match(/vaultExportPw = '';\s+vaultExportAttempted = false;/g)?.length, cleared);
});

test('an encrypted board is exported only under a strong password or after opting out, and imports take any password', async () => {
  const run = async (mode: 'export' | 'import', password: string, backupWeakOk = false) => {
    const used: string[] = [];
    const scope = {
      backupBusy: false, backupError: '', backupAttempted: false, backupWrongPassword: false, backupMode: mode, backupPassword: password, backupStep: 'password', backupFile: null,
      backupTooWeak: mode === 'export' && !backupWeakOk && !roomPasswordOk(password, ''), backupFieldsEl: null, pendingEncryptedImport: 'file', roomId: 'r',
      ydoc: {}, liveBoard: () => new Uint8Array(1), flushToDoc() {}, saveFile() {}, closeBackupDialog() {}, prefersReducedMotion: () => true, focusFirstInvalid() {},
      encodeEncryptedBoardBackup: async (_: unknown, value: string) => { used.push(value); return '{}'; },
      decodeEncryptedBoardBackup: async (_: unknown, value: string) => { used.push(value); return new Uint8Array(1); },
      applyBoardUpdate: async () => {}, t: (_: unknown, key: string) => key, dict: {},
    };
    await functions('tools/Whiteboard.svelte', ['confirmBackupPassword'], scope).confirmBackupPassword();
    return used;
  };
  assert.deepEqual(await run('export', 'a'), []);
  assert.deepEqual(await run('export', 'a', true), ['a']);
  assert.deepEqual(await run('export', '  ', true), [], 'opting out of the rules still needs a password');
  assert.deepEqual(await run('export', STRONG), [STRONG]);
  assert.deepEqual(await run('import', 'a'), ['a']);
});

function withAddress<T>(address: string, run: (address: URL) => T): T {
  const url = new URL(address);
  const before = ['location', 'history'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  Object.defineProperty(globalThis, 'location', { value: url, configurable: true });
  Object.defineProperty(globalThis, 'history', { value: { state: null, replaceState: (_: unknown, __: string, to: string) => { url.href = new URL(to, url).href; } }, configurable: true });
  try {
    return run(url);
  } finally {
    for (const [name, descriptor] of before) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  }
}

test('the board link that asks for the password never carries one from the address bar', () => {
  for (const board of ['https://x.test/whiteboard/team', 'https://x.test/app?room=team&kind=whiteboard']) {
    for (const hash of [`#${withRoomKey('', 'secret').split('#')[1]}`, '#pw=%%%', '#other', '']) {
      const link = functions('tools/Whiteboard.svelte', ['roomLink'], { window: {}, location: new URL(board + hash) }).roomLink();
      assert.equal(link, board);
      assert.equal(inviteText({}, 'board', link, true).includes('#'), false);
    }
  }
});

test('sharing a room from the app never adds a password from the address bar', async () => {
  const room = 'https://x.test/app?room=team&kind=chat';
  const shared: string[] = [];
  const scope = {
    window: { location: new URL(withRoomKey(room, 'secret')) }, navigator: { share: async ({ url }: { url: string }) => { shared.push(url); } },
    activeRoomLabel: 'team', activeRoomId: 'team', roomCallState: { active: false }, inviteIntro: () => '', dict: {},
  };
  await functions('app/MobileApp.svelte', ['shareRoom'], scope).shareRoom();
  assert.deepEqual(shared, [room]);
});

test('a board key pasted into an open tab leaves the address bar and is asked about unless the open board is known to be the right one', () => {
  const paste = (state: Record<string, unknown>, content = false) => withAddress(withRoomKey('https://x.test/whiteboard/team', 'from link'), (address) => {
    const notices: string[] = [];
    const stored = new Map([['wb-pw:team', 'typed']]);
    let closed = 0;
    const scope: Record<string, any> = {
      takeRoomKeyFromHash, needsPassword: false, passwordInput: 'typed', passwordError: 'wrong', passwordConfirmed: false, entryRun: 3, roomId: 'team',
      boardHasContent: () => content, showNotice: (text: string) => notices.push(text), t: (_: unknown, key: string) => key, dict: {},
      ws: { close: () => { closed++; } }, resetMembership() {}, persistTimer: null, snapshot: null, acceptedPassword: 'typed', sharePassword: '', readyOpen: false,
      inviteOpen: false, connected: true, verified: true, verifying: false, roomFull: false, lockedOut: false, boardMissing: false, sessionStorage: { removeItem: (key: string) => { stored.delete(key); } }, ...state,
    };
    functions('tools/Whiteboard.svelte', ['onHashChange', 'leaveUnconfirmedBoard'], scope).onHashChange();
    assert.equal(address.href, 'https://x.test/whiteboard/team');
    return { scope, notices, stored, closed };
  });

  const waiting = paste({ needsPassword: true });
  assert.equal(waiting.scope.passwordInput, 'from link');
  assert.equal(waiting.scope.entryRun, 4, 'a password still being checked gives way to the link');

  const wrong = paste({});
  assert.equal(wrong.scope.needsPassword, true, 'an empty board nobody vouched for asks for the password again');
  assert.equal(wrong.scope.passwordInput, 'from link');
  assert.equal(wrong.closed, 1);
  assert.equal(wrong.stored.size, 0, 'a reload does not open the wrong board again');

  for (const [state, content] of [[{ passwordConfirmed: true }, false], [{}, true]] as const) {
    const kept = paste(state, content);
    assert.equal(kept.scope.needsPassword, false);
    assert.equal(kept.scope.passwordInput, 'typed');
    assert.deepEqual(kept.notices, ['whiteboard.linkOtherPassword']);
  }
  const same = paste({ passwordInput: 'from link' });
  assert.equal(same.scope.needsPassword, false);
  assert.deepEqual(same.notices, []);
  const board = readFileSync(new URL('../src/components/tools/Whiteboard.svelte', import.meta.url), 'utf8');
  assert.match(board, /window\.addEventListener\('hashchange', onHashChange\)/);
  assert.match(board, /window\.removeEventListener\('hashchange', onHashChange\)/);
});

test('a password in the link wins over one handed to a board that never opened, and leaves the address bar', async () => {
  const stored = new Map([['whiteboard-share', 'team'], ['whiteboard-invite-copied', 'team'], ['wb-pw:team', 'handed']]);
  const entered: string[] = [];
  await withAddress(withRoomKey('https://x.test/whiteboard/team', 'from link'), async (address) => {
    const scope = {
      window: {}, roomId: 'team', initialPassword: '', appMode: false, isAppLocked: () => false, takeRoomKeyFromHash, takeBoardPassword, takeInviteCopied,
      sessionStorage: { getItem: (key: string) => stored.get(key) ?? null, removeItem: (key: string) => { stored.delete(key); } },
      sharePassword: '', readyOpen: false, readyCopied: false, passwordInput: '', needsPassword: false, enterWithPassword: async (password: string) => { entered.push(password); },
      notePasswordFromLink: async () => {}, entryRun: 0, destroyed: false,
    };
    await functions('tools/Whiteboard.svelte', ['initRoom'], scope).initRoom();
    assert.equal(address.hash, '');
  });
  assert.deepEqual(entered, ['from link']);
  assert.equal(stored.has('whiteboard-share'), false);
  assert.equal(stored.has('whiteboard-invite-copied'), false);
});

test('a board knows once that its invite was copied on the start screen, and only for its own name', () => {
  const session = (entries: [string, string][]) => {
    const data = new Map(entries);
    return { data, getItem: (key: string) => data.get(key) ?? null, removeItem: (key: string) => { data.delete(key); } };
  };
  const own = session([['whiteboard-invite-copied', 'team']]);
  assert.equal(takeInviteCopied(own, 'team'), true);
  assert.equal(takeInviteCopied(own, 'team'), false);
  const other = session([['whiteboard-invite-copied', 'other']]);
  assert.equal(takeInviteCopied(other, 'team'), false);
  assert.equal(other.data.size, 0, 'nothing is left for a later visit');
});
