import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const css = read('src/styles/global.css');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(svelte|astro|css)$/.test(name)) out.push(full);
  }
  return out;
}

test('colour tokens meet WCAG AA contrast in both themes', () => {
  const output = execFileSync(process.execPath, [join(root, 'scripts/contrast-check.mjs')], { encoding: 'utf8' });
  assert.doesNotMatch(output, /FAIL/);
});

test('interactive controls are 40px, and 44px on coarse pointers', () => {
  const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n {4}\}/g)].map((m) => m[1]).join('\n');
  const cases: [string, RegExp, RegExp][] = [
    ['.btn', /\.btn,\n\s+\.btn-secondary,[\s\S]*?\{[^}]*min-h-10/, /\.btn-link\),\n\s+\.btn-sm \{\s*@apply min-h-11/],
    ['.nav__link', /\.nav__link \{[^}]*min-h-10/, /\.nav__link \{\s*@apply min-h-11/],
    ['.menu__item', /\.menu__item \{[^}]*min-h-10/, /\.menu__item \{\s*@apply min-h-11/],
    ['.tab', /\.tab \{[^}]*min-h-10/, /\.tab \{\s*@apply min-h-11/],
  ];
  for (const [name, base, touch] of cases) {
    assert.match(css, base, `${name} lacks min-h-10`);
    assert.match(coarse, touch, `${name} lacks min-h-11 on coarse pointers`);
  }
});


test('motion tokens are 100/180/320 ms', () => {
  assert.match(css, /--duration-fast:\s*100ms/);
  assert.match(css, /--duration-base:\s*180ms/);
  assert.match(css, /--duration-slow:\s*320ms/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
});

test('no gradients, glass, blur or pill radii in components and pages', () => {
  const files = [...walk(join(root, 'src/components')), ...walk(join(root, 'src/pages')), ...walk(join(root, 'src/layouts'))];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /(?<!mask-image: )(linear|radial|conic)-gradient\(/, `${file} has a gradient`);
    assert.doesNotMatch(text, /backdrop-filter:\s*(?!none)/, `${file} uses backdrop-filter`);
    assert.doesNotMatch(text, /\b(?:9{3,4}px)\b/, `${file} has a pill radius`);
    assert.doesNotMatch(text, /\bblur\(/, `${file} uses blur`);
  }
});

test('an unfocused chat is blurred, not just dimmed', () => {
  const rules = css.match(/\.chat-away[^{]*\{[^}]*\}/g)?.join('\n') ?? '';
  for (const target of ['.chat-messages', '.chat-reply-bar', '.chat-schedule-item__text', 'textarea', 'img', 'video']) assert.ok(rules.includes(target), target);
  const text = rules.match(/[^{}]*\{\s*filter: blur\(10px\)/)?.[0] ?? '';
  for (const target of [
    '.chat-avatar', '.chat-me-pill__name', '.chat-me', '.chat-members', '.chat-typing__row', '.chat-call-banner__meta', '.app-incoming__name', '.app-room-info__title',
    '.app-room-heading', '.invite-card', '.save-room__name', '.modal__title-row .badge', '.call__avatar', '.call__name', '.call__peer-name', '.call-mini__avatar', '.call-mini__sub', '.chat-call-fullscreen__meta',
  ]) assert.match(text, new RegExp(`${target.replaceAll('.', '\\.')}(?=[,)])`), target);
  assert.ok(rules.includes('.handoff__qr'));
  assert.ok((rules.match(/filter: blur\((?:[1-9]\d)px\)/g)?.length ?? 0) >= 2);
  for (const file of ['ChatRoom', 'ChatCall']) {
    const text = readFileSync(join(root, `src/components/tools/${file}.svelte`), 'utf8');
    assert.equal(text.match(/class:chat-away=\{blurWhenAway && blurred\}/g)?.length, file === 'ChatRoom' ? 2 : 4, file);
  }
  const room = read('src/components/tools/ChatRoom.svelte');
  assert.match(room, /<div class="chat-container" class:chat-away=/, 'the whole chat, with every sheet inside it');
  assert.match(room, /<Modal\s+open\s+\{dict\}\s+class=\{blurWhenAway && blurred \? 'invite-modal chat-away' : 'invite-modal'\}/, 'the invite leaves the chat for document.body');
  const app = read('src/components/app/MobileApp.svelte');
  assert.match(app, /<ChatRoom\s[^]*?bind:appAway=\{roomAway\}/);
  assert.match(app, /<Navbar\s+class="app-room-bar [^"]*\{activeView === 'room' && roomAway \? 'chat-away ' : ''\}[^]*?<h1 class="app-room-heading">/, 'the room name in the navigation bar is outside the chat');
  assert.match(app, /if \(locked \|\| !mountedRoomId\) roomAway = false;/, 'a closed chat leaves no blur behind');
});

test('a chat that opens in an unfocused window starts blurred', () => {
  const room = read('src/components/tools/ChatRoom.svelte');
  const mount = room.slice(room.indexOf('  onMount(() => {'));
  const check = mount.indexOf('blurred = document.hidden || !document.hasFocus();');
  assert.ok(check > 0 && check < mount.indexOf('void initChat();'));
});
