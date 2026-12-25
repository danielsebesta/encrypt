import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, sep } from 'node:path';
import { GUARDS, SHARED_FILES, assertPending, pending } from './pending';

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
  for (const target of ['.chat-messages', '.chat-reply-bar', '.chat-schedule-item__text', '.chat-file-error,', '.chat-file-error--site', '.chat-lightbox__name', 'textarea', 'img', 'video']) assert.ok(rules.includes(target), target);
  const text = rules.match(/[^{}]*\{\s*filter: blur\(10px\)/)?.[0] ?? '';
  for (const target of [
    '.chat-avatar', '.room-head__name', '.chat-me', '.chat-members', '.key-strip__text', '.chat-typing__row', '.chat-call-banner__meta', '.app-incoming__name', '.app-room-info__title',
    '.app-room-heading', '.invite-card', '.save-room__name', '.modal__title-row .badge', '.call__avatar', '.call__name', '.call__peer-name', '.call-mini__avatar', '.call-mini__sub', '.chat-call-fullscreen__meta',
  ]) assert.match(text, new RegExp(`${target.replaceAll('.', '\\.')}(?=[,)])`), target);
  assert.ok(rules.includes('.handoff__qr'));
  assert.ok((rules.match(/filter: blur\((?:[1-9]\d)px\)/g)?.length ?? 0) >= 2);
  const count = (file: string, pattern: RegExp) => read(`src/components/tools/${file}.svelte`).match(pattern)?.length ?? 0;
  assert.equal(count('ChatRoom', /class:chat-away=\{blurWhenAway && blurred\}/g), 2);
  assert.match(read('src/components/tools/ChatCall.svelte'), /const away = \$derived\(blurWhenAway && blurred\);/);
  assert.equal(count('ChatCall', /class:chat-away=\{blurWhenAway && blurred\}/g), 1, 'the full screen');
  assert.equal(count('ChatCall', /<CallTile\b/g), 2);
  assert.equal(count('ChatCall', /<Call(?:Tile|Mini)\b[^]*?\{away\}/g), 3, 'my tile, the others and the strip');
  assert.match(read('src/components/tools/ChatCall.svelte'), /<Modal[^>]*class=\{blurWhenAway && blurred \? 'call-settings chat-away' : 'call-settings'\}/, 'the settings leave the chat for document.body');
  for (const file of ['chat/CallTile', 'chat/CallMini']) assert.equal(count(file, /class:chat-away=\{away\}/g), 1, file);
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

function sources(): { path: string; text: string }[] {
  return readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(svelte|astro|css|ts)$/.test(name))
    .map((name) => ({ path: `src/${name.split(sep).join('/')}`, text: read(`src/${name}`).replace(/\/\*[^]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' ')) }));
}

const src = sources();

/** Every match of a pattern that a rule turns down, by file, with its line. */
function scan(pattern: RegExp, refuse: (m: RegExpMatchArray, path: string) => boolean = () => true): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const { path, text } of src) {
    for (const m of text.matchAll(pattern)) if (refuse(m, path)) (found[path] ??= []).push(`${text.slice(0, m.index).split('\n').length} ${m[0].trim().replace(/\s+/g, ' ').slice(0, 120)}`);
  }
  return found;
}

const px = (value: string) => {
  const m = value.match(/^(-?\d*\.?\d+)(px|rem)$/);
  return m ? Number(m[1]) * (m[2] === 'rem' ? 16 : 1) : null;
};

const TYPE_SCALE = [12, 14, 16, 18, 20, 24];
/** Sizes outside the scale that mean it: the fluid page title and hero, and a message that is only emoji. */
const OWN_SIZE: Record<string, RegExp> = { 'src/styles/global.css': /^(?:clamp\((?:1\.75|2\.125)rem, .*, 2\.75rem\)|2\.5rem|1em|0|calc\(var\(--cell\) \* 0\.75\))$/ };

test('text has the sizes of the type scale', () => {
  assertPending('font-size', scan(/(?<![\w-])font-size:\s*([^;}"\n]+)|\btext-\[(-?[\d.]+(?:px|rem|em))\]|(?<![\w-])text-([3-9]xl)(?![\w-])|\btext-\[length:([^\]]+)\]|(?<![\w-])style:font-size=["'{]*([^"'}]+)/g, (m, path) => {
    const value = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]).trim();
    return !/^(?:inherit|var\(--[\w-]+\))$/.test(value) && !TYPE_SCALE.includes(px(value) ?? 0) && !OWN_SIZE[path]?.test(value);
  }), 'use 12, 14, 16, 18, 20 or 24 px (text-xs to text-2xl); in /app also var(--app-type-…)');
});

test('the font shorthand brings no size or weight of its own', () => {
  assertPending('font-shorthand', scan(/(?<![\w-])font:\s*([^;}"\n]+)|(?<![\w-])style:font=["'{]*([^"'}]+)/g, (m) => /\d/.test((m[1] ?? m[2]).replace(/var\([^()]*\)/g, ''))), 'write font-size and font-weight from the scale, or font: inherit; in /app also font: var(--md-type-…)');
});

test('type is 400, 500 or 600; 700 is only for <strong> in a message', () => {
  const ruleOf = (m: RegExpMatchArray) => m.input!.slice(0, m.index).match(/([^{}]*)\{[^{}]*$/)?.[1] ?? '';
  assertPending('font-weight', scan(/(?<![\w-])font-weight:\s*([^;}"\n]+)|(?<![\w.-])font-(?:thin|light|bold|extrabold|black)(?![\w-])|(?<![\w-])font-\[(?:weight:)?(\d+)\]|(?<![\w-])style:font-weight=["'{]*([^"'}]+)/g, (m) => {
    const value = m[1] ?? m[2] ?? m[3];
    if (!value) return true;
    return !/^(?:400|500|600|inherit)$/.test(value.trim()) && !/@font-face|\.chat-md strong/.test(ruleOf(m));
  }), 'use 400, 500 or 600');
});

test('corners come from the radius tokens', () => {
  assertPending('radius', scan(/border(?:-[a-z]+)*-radius:\s*([^;}"\n]+)|\brounded(?:-[a-z]+)?-\[[^\]]+\]/g, (m, path) => {
    const value = (m[1] ?? m[0]).replace(/!important/, '').trim();
    if (path === 'src/components/PasswordChecklist.svelte' && value === '2px') return false;
    return !value.split(/\s+(?![^(]*\))/).every((part) => /^(?:0|50%|inherit|var\(--[\w-]+\)|calc\(var\(--[\w-]+\) [+-] [12]px\))$/.test(part));
  }), 'use var(--radius-xs), var(--radius-md) or var(--radius-lg); 50% for a picture of a person');
});

test('gaps, paddings and margins sit on whole pixels', () => {
  assertPending('spacing', scan(/(?<![\w-])(?:(?:row-|column-)?gap|(?:padding|margin)(?:-[a-z]+)*):\s*([^;}"\n]+)/g, (m) => [...m[1].matchAll(/(?<![\w.-])-?\d*\.?\d+(?:px|rem)\b/g)].some(([v]) => Math.abs(px(v)! - Math.round(px(v)!)) > 0.01)), 'round to the 4 px grid, or 6 and 10 px inside a control');
});

test('transitions and animations take their time from the motion tokens', () => {
  assertPending('duration', scan(/(?<![\w-])(?:transition|animation)(?:-duration)?:\s*([^;}]+)/g, (m) => [...m[1].replace(/var\([^()]*\)|\* \d+ms/g, '').matchAll(/(?<![\w.-])(\d*\.?\d+)m?s\b/g)].some(([, n]) => Number(n) > 0.01)), 'use var(--duration-fast), -base, -spring, … from global.css');
});

test('nobody asks for reduced motion on their own', () => {
  assertPending('reduced-motion', scan(/matchMedia\(\s*['"`]\(prefers-reduced-motion/g, (_, path) => path !== 'src/lib/appPrefs.ts'), 'call prefersReducedMotion() from lib/appPrefs.ts, which also knows the switch in /app');
});

/** The selectors of a stylesheet that answer hover outside a hover media query, with their place in the text. */
function bareHovers(css: string): { at: number; selector: string }[] {
  const out: { at: number; selector: string }[] = [];
  const open: string[] = [];
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '"' || c === "'") {
      while (++i < css.length && css[i] !== c && css[i] !== '\n') if (css[i] === '\\') i++;
    } else if (c === '{') {
      const prelude = css.slice(start, i).trim();
      if (!prelude.startsWith('@') && /:hover(?![\w-])/.test(prelude) && !open.some((rule) => /^@media\b[^]*\(\s*hover\s*:\s*hover\s*\)/.test(rule))) {
        const selectors = prelude.split(/,(?![^(]*\))/).map((selector) => selector.trim().replace(/\s+/g, ' '));
        for (const selector of selectors) {
          if (!/:hover(?![\w-])/.test(selector.replace(/:not\(:hover\)/g, ''))) continue;
          // Listed together with its resting form it only repeats what is there without a pointer.
          if (selectors.includes(selector.replace(/:hover(?:(?<=:hover):not\([^()]*\))?/g, ''))) continue;
          out.push({ at: start + css.slice(start).search(/\S/), selector });
        }
      }
      open.push(prelude);
      start = i + 1;
    } else if (c === '}') {
      open.pop();
      start = i + 1;
    } else if (c === ';') start = i + 1;
  }
  return out;
}

test('the hover guard sees every way to write a hover and no Tailwind class', () => {
  const caught = (css: string) => bareHovers(css).length;
  for (const css of ['.a:hover {}', '.a:hover:not(:disabled) {}', '.a:hover::before {}', '.a { &:hover {} }', '.a *:hover {}', '.a:hover:focus-visible {}', ':global(.a:hover) .b {}', '.a:hover .b {}', '.a:is(:hover, :focus) {}', '.a:hover,\n.b {}', '@media (max-width: 10px) { .a:hover {} }', '.a { content: "}"; } .a:hover {}']) assert.equal(caught(css), 1, css);
  for (const css of ['@media (hover: hover) { .a:hover {} }', '@media (hover:hover) and (pointer: fine) { .a { &:hover::after {} } }', '@media (min-width: 10px) { @media (hover: hover) { .a:hover {} } }', '.a { @apply dark:hover:underline; color: red; }', '.a,\n.a:hover:not(:disabled) {}', '.a:not(:hover) {}', '.hover-card {}']) assert.equal(caught(css), 0, css);
});

test('component styles answer hover only where a pointer can hover', () => {
  const found: Record<string, string[]> = {};
  for (const { path, text } of src) {
    const add = (at: number, what: string) => (found[path] ??= []).push(`${text.slice(0, at).split('\n').length} ${what.slice(0, 120)}`);
    if (path.endsWith('.css')) for (const { at, selector } of bareHovers(text)) add(at, selector);
    else {
      for (const m of text.matchAll(/<style\b[^>]*>([^]*?)<\/style>/g)) for (const { at, selector } of bareHovers(m[1])) add(m.index + m[0].indexOf('>') + 1 + at, selector);
      for (const m of text.matchAll(/\[&[^\]\s]*:hover[^\]\s]*\]:/g)) add(m.index, m[0]);
    }
  }
  assertPending('hover', found, 'put :hover into @media (hover: hover) and (pointer: fine)');
});

test('a missing value is named, not called "this field"', () => {
  assertPending('generic-error', scan(/common\.fieldRequired/g), 'use common.error.message, .picture, .sound, .file, .chatText, .password or .newPassword');
});

test('required fields carry no mark', () => {
  assertPending('required-mark', scan(/label__required/g, (_, path) => path !== 'src/styles/global.css'), 'delete the span; a field that may stay empty says so with optional={…} on Field');
});

test('user-facing text in the source uses the ellipsis character', () => {
  assertPending('ellipsis', scan(/^(?!\s*(?:\/\/|\*)).*(?:[\p{L}\p{N}} ]\.\.\.(?=['"`<])|[\p{L}\p{N}]\.\.\.(?=\s+\p{L}|\s*$)).*$/gmu, (m) => !/pushDebug\(/.test(m[0])), 'write … instead of three dots');
});

test('the waiting list is sorted, names guards that exist and holds no shared file', () => {
  const keys = Object.keys(pending);
  assert.deepEqual(keys, [...keys].sort(), 'sort tests/pending.json by key');
  for (const key of keys) {
    const [guard, path, ...rest] = key.split(' ');
    assert.ok(GUARDS.includes(guard), `${key}: there is no guard called ${guard}`);
    assert.ok(path && !rest.length && Number.isInteger(pending[key]) && pending[key] > 0, `${key}: "<guard> <path>": <count above zero>`);
    assert.doesNotMatch(path, SHARED_FILES, `${key}: a shared file may not wait`);
  }
});
