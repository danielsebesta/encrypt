import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { compile } from 'svelte/compiler';
import { peek } from '../src/components/ui/peek';
import { afterTyping } from '../src/lib/madePassword';
import { dropFiles } from '../src/components/tools/dropFiles';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const WITHOUT_ID = `<script lang="ts">
  import Field from './src/components/ui/Field.svelte';
  import PassphraseField from './src/components/PassphraseField.svelte';
  let props = $props();
</script>
<Field label="Password">{#snippet children(control)}<PassphraseField {...props} id={control.id} />{/snippet}</Field>`;

/** Compiles the real components. The bundle goes to the system's temporary directory, never into the checkout. */
const svelte: Plugin = {
  name: 'svelte',
  setup(b) {
    const server = (source: string, filename: string) => compile(source, { filename, generate: 'server' }).js.code;
    b.onResolve({ filter: /^without-id$/ }, () => ({ path: join(root, 'WithoutId.svelte'), namespace: 'memory' }));
    b.onLoad({ filter: /.*/, namespace: 'memory' }, ({ path }) => ({ contents: server(WITHOUT_ID, path), loader: 'js', resolveDir: root }));
    b.onLoad({ filter: /\.svelte$/ }, ({ path }) => ({ contents: server(readFileSync(path, 'utf8'), path), loader: 'js' }));
  },
};

const dir = mkdtempSync(join(tmpdir(), 'passphrase-field-'));
const outfile = join(dir, 'out.mjs');
await build({
  stdin: {
    contents: `
      export { render } from 'svelte/server';
      export { default as WithoutId } from 'without-id';
      export { default as PassphraseField } from './src/components/PassphraseField.svelte';
      export { default as PasswordChecklist } from './src/components/PasswordChecklist.svelte';
      export { generatePassphrase } from './src/lib/passphrase';
      export { genRoomPassphrase } from './src/lib/roomPassphrase';
      export { madePassword, markMade, startsReadable } from './src/lib/madePassword';
    `,
    resolveDir: root,
    loader: 'ts',
  },
  outfile, bundle: true, format: 'esm', platform: 'node', plugins: [svelte], logLevel: 'silent',
});
const app = await import(pathToFileURL(outfile).href).finally(() => rmSync(dir, { recursive: true, force: true }));

const dict = JSON.parse(read('src/locales/en.json')) as Record<string, string>;
/** Every render is a new mount, as after Next and Back in a guide. */
const mount = (component: unknown, props: Record<string, unknown>): 'readable' | 'hidden' => {
  const html = app.render(component, { props: { dict, ...props } }).body as string;
  assert.notEqual(html.includes('<textarea'), html.includes('type="password"'), html);
  return html.includes('<textarea') ? 'readable' : 'hidden';
};

test('a field never uncovers a password it does not know to be generated, however often it is mounted', () => {
  for (const [name, component, props] of [['without an id', app.WithoutId, {}], ['with a fixed id', app.PassphraseField, { id: 'pw' }]] as const) {
    for (let times = 0; times < 2; times++) {
      assert.equal(mount(component, { ...props, value: 'my own password' }), 'hidden', name);
      assert.equal(mount(component, { ...props, value: 'my own password', revealed: true }), 'hidden', `${name}, although the caller remembers it as uncovered`);
    }
  }
  const source = read('src/components/PassphraseField.svelte');
  const onMount = source.match(/\n  onMount\([\s\S]*?\n  \}\);/)![0];
  assert.doesNotMatch(onMount, /revealed = |show\((?!false\))/, 'mounting decides once, before the first paint, and nothing uncovers the value afterwards');
});

test('a generated password is readable on every mount until somebody covers it or changes it', () => {
  for (const generate of [app.generatePassphrase, app.genRoomPassphrase]) {
    const made = generate() as string;
    assert.equal(mount(app.WithoutId, { value: made }), 'readable');
    assert.equal(mount(app.WithoutId, { value: `${made}x` }), 'hidden');
    assert.equal(mount(app.PassphraseField, { id: 'pw', value: made, mode: 'enter' }), 'hidden', 'an entered password is never uncovered by itself');
    app.madePassword(made).hidden = true;
    assert.equal(mount(app.WithoutId, { value: made }), 'hidden');
  }
});

test('a field that shows typed passwords on purpose stops as soon as the person has covered one', () => {
  for (const [name, component, props] of [['without an id', app.WithoutId, {}], ['with a fixed id', app.PassphraseField, { id: 'pw' }]] as const) {
    assert.equal(mount(component, { ...props, plain: true, value: 'my own password', revealed: true }), 'readable', name);
    assert.equal(mount(component, { ...props, plain: true, value: 'my own password', revealed: false }), 'hidden', name);
    const made = app.generatePassphrase() as string;
    assert.equal(mount(component, { ...props, plain: true, value: made, revealed: false }), 'readable', `${name}: a new generated one after an old one was covered`);
    app.madePassword(made).hidden = true;
    assert.equal(mount(component, { ...props, plain: true, value: made, revealed: true }), 'hidden', name);
  }
  const components = (readdirSync(join(root, 'src/components'), { recursive: true, encoding: 'utf8' })).filter((file) => file.endsWith('.svelte'));
  let callers = 0;
  for (const file of components) {
    const text = read(join('src/components', file));
    for (const [tag] of text.matchAll(/<PassphraseField\b[^\n]*/g)) {
      if (!/\splain[\s=]/.test(tag)) continue;
      callers++;
      const name = tag.match(/bind:revealed=\{(\w+)\}/)?.[1];
      assert.ok(name && new RegExp(`let ${name} = (?:\\$state\\()?true`).test(text), `${file}: plain needs bind:revealed, starting at true, to remember that the person covered the password`);
    }
  }
  assert.ok(callers >= 1);
});

test('one rule decides on mount and when a parent hands over a value, and a covered generated password obeys it', () => {
  const made = app.generatePassphrase() as string;
  const field = { value: made, mode: 'new', plain: false, revealed: false };
  assert.equal(app.startsReadable(field), true);
  assert.equal(app.startsReadable({ ...field, mode: 'enter', plain: true, revealed: true }), false);
  app.madePassword(made).hidden = true;
  assert.equal(app.startsReadable({ ...field, revealed: true }), false);
  assert.equal(app.startsReadable({ ...field, value: '', revealed: true }), false);
  assert.equal(read('src/components/PassphraseField.svelte').match(/startsReadable\(\{/g)?.length, 2);
});

test('holding the eye changes nothing that is remembered, and a button that is taken away stays silent', async (t) => {
  const source = read('src/components/PassphraseField.svelte');
  const look = source.match(/\n  function look\([\s\S]*?\n  \}\n/)![0];
  assert.doesNotMatch(look, /revealed = |hidden = |shownByUser/, 'a look only sets peeking');
  assert.match(source, /shownByUser = !readable && !madePassword\(value\);/, 'showing a generated password is not asking to see a typed one');
  assert.match(source, /const hide = \(\) => \{ if \(mode === 'enter'\) void show\(false\); \};/, 'through show(), which keeps the focus');

  const page = globalThis as Record<string, any>;
  const listeners = new EventTarget();
  const fakes = { document: new EventTarget(), addEventListener: listeners.addEventListener.bind(listeners), removeEventListener: listeners.removeEventListener.bind(listeners) };
  Object.assign(page, fakes);
  t.after(() => { for (const name of Object.keys(fakes)) delete page[name]; });
  const hold = async () => {
    const button = Object.assign(new EventTarget(), { isConnected: true });
    const calls: boolean[] = [];
    const action = peek(button as unknown as HTMLElement, { onpeek: (shown) => calls.push(shown) });
    button.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(calls, [true]);
    return { button, calls, action };
  };
  const taken = await hold();
  taken.button.dispatchEvent(new Event('blur'));
  taken.button.isConnected = false;
  taken.action.destroy();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(taken.calls, [true], 'the blur of a removed button comes in the middle of an update');
  const left = await hold();
  left.button.dispatchEvent(new Event('blur'));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(left.calls, [true, false], 'losing focus still ends the look');
  await new Promise((resolve) => setTimeout(resolve, 200));
  listeners.dispatchEvent(new Event('pointerup'));
  const late = new Event('click', { cancelable: true });
  left.button.dispatchEvent(late);
  assert.equal(late.defaultPrevented, true, 'the click of a late release does not open what the look had closed');
  const next = new Event('click', { cancelable: true });
  left.button.dispatchEvent(next);
  assert.equal(next.defaultPrevented, false, 'the click after that is a click again');
  left.action.destroy();
});

test('the page keeps a few marks of what it generated, never the passwords', () => {
  const first = app.generatePassphrase() as string;
  for (let i = 0; i < 40; i++) app.generatePassphrase();
  assert.equal(mount(app.WithoutId, { value: first }), 'hidden', 'an old mark is dropped, and then the field stays covered');
  const source = read('src/lib/madePassword.ts');
  assert.equal(source.match(/made\.set\(/g)?.length, 1);
  assert.match(source, /made\.set\(key, \{ hidden: false, shown: false \}\)/);
});

test('every generator marks what it makes', () => {
  for (const file of ['src/lib/passphrase.ts', 'src/lib/roomPassphrase.ts']) assert.match(read(file), /return markMade\(/, file);
  for (const file of ['ChatCipher', 'ChatCreate', 'PhotoCipher', 'Steganography', 'TimeCapsule', 'WhiteboardCreate'].map((name) => `src/components/tools/${name}.svelte`)) {
    const text = read(file);
    for (const [, name] of text.matchAll(/<PassphraseField\b[^\n]*?\bgenerate=\{(\w+)\}/g)) {
      const own = text.match(new RegExp(`function ${name}\\([^)]*\\)[^{]*\\{[\\s\\S]*?\\n  \\}`))?.[0];
      assert.ok(own ? /markMade\(/.test(own) : new RegExp(`import \\{ ${name} \\} from '../../lib/(?:passphrase|roomPassphrase)'`).test(text), `${file}: ${name}`);
    }
  }
});

test('text composed over a readable password is masked at once and swapped for a password field at the end', () => {
  const field = { readable: true, composing: true, shownByUser: false, plain: false };
  assert.equal(afterTyping(field), 'mask');
  assert.equal(afterTyping({ ...field, composing: false }), 'hide');
  assert.equal(afterTyping({ ...field, shownByUser: true }), 'keep');
  assert.equal(afterTyping({ ...field, plain: true }), 'keep');
  assert.equal(afterTyping({ ...field, readable: false }), 'keep');
  const source = read('src/components/PassphraseField.svelte');
  assert.match(source, /oninput=\{typed\}\s*oncompositionend=\{typed\}/);
  assert.match(source, /if \(next === 'mask'\) masked = true;/);
  assert.match(read('src/styles/global.css'), /\.passphrase--masked \.input\.input \{\s*-webkit-text-security: disc;/);
});

test('the strength line names the rule that is really broken', () => {
  const rules = (distinct: boolean) => [true, true, true, distinct].map((ok, i) => ({ ok, label: `rule ${i}` }));
  const line = (distinct: boolean) => (app.render(app.PasswordChecklist, { props: { dict, id: 'r', label: 'Rules', rules: rules(distinct), password: 'Warm-Pier79-Napkin-Orchard-Granite', filled: true } }).body as string).match(/class="strength__text[\s\S]*?<\/p>/)![0];
  assert.match(line(false), /rule 3/);
  assert.doesNotMatch(line(false), /more word/);
  assert.match(line(true), /more word/);
});

test('a file dropped on a zone that is switched off neither opens nor counts', (t) => {
  const page = globalThis as { window?: unknown };
  page.window = {};
  t.after(() => { delete page.window; });
  const zone = new EventTarget() as EventTarget & Record<string, any>;
  const lit = new Set<string>();
  let changes = 0;
  const input = { disabled: true, multiple: false, files: null, dispatchEvent: () => { changes++; } };
  Object.assign(zone, { querySelector: () => input, offsetParent: {}, contains: () => false, classList: { toggle: (name: string, on: boolean) => { if (on) lit.add(name); else lit.delete(name); } } });
  dropFiles(zone as unknown as HTMLElement);
  const send = (type: string) => {
    const event = Object.assign(new Event(type, { cancelable: true }), { dataTransfer: { types: ['Files'], items: [], files: [{}], dropEffect: '' } });
    zone.dispatchEvent(event);
    return event;
  };
  const over = send('dragover');
  assert.equal(over.dataTransfer.dropEffect, 'none');
  assert.equal(lit.size, 0);
  assert.equal(send('drop').defaultPrevented, true, 'the browser would open the file in place of the page');
  assert.equal(changes, 0);
});

test('the gliding highlight, focus in guides and ticks keep the rules they need', () => {
  const css = read('src/styles/global.css');
  assert.match(css, /@media not \(forced-colors: active\) \{\s*\.glides > \.chip \{\s*@apply bg-transparent;\s*\}\s*\.glides\.glides :is\(/);
  assert.match(css, /\.modal__body:has\(> \.wizard > \.form-actions\) \{\s*scroll-padding-bottom:/);
  assert.match(css, /@media \(forced-colors: active\) \{\s*\.tick\[aria-pressed="true"\] \{\s*forced-color-adjust: none;/);
});
