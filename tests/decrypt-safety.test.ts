import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import ts from 'typescript';
import { WIPE_SS_PREFIXES } from '../src/lib/appWipe';
import { createFileKey, openChunkedFile, sealChunkManifest, sealFileChunk } from '../src/lib/chunkedFile';
import { MAX_LEGACY_CHUNKED_PLAIN_BYTES, readLimited } from '../src/lib/httpLimits';
import { readResponseProgress } from '../src/lib/httpProgress';
import { decryptSendBlob, downloadFirstSource, downloadSources, MAX_DOWNLOAD_SOURCES, prepareSendUpload } from '../src/lib/sendClient';
import { encodeShareDrop, parseShareDrop } from '../src/lib/shareDrop';
import { decodeShareKey, encodeShareKey, formatShareFragment, isCapsuleFragment, parseShareFragment, splitShareKey, viewOnceMarker, withShareKey } from '../src/lib/shareLink';
import { trimTrailing } from '../src/lib/trailing';

const source = (name: string) => readFileSync(new URL(`../src/components/tools/${name}.svelte`, import.meta.url), 'utf8');

/** Runs the named declarations of a component script as they are written, with the rest of its scope supplied. */
function componentScope(component: string, names: string[], env: Record<string, unknown> = {}, state = ''): any {
  const script = source(component).match(/<script lang="ts">([\s\S]*?)<\/script>/)![1];
  const file = ts.createSourceFile('component.ts', script, ts.ScriptTarget.ES2022, true);
  const found = new Map<string, string>();
  for (const node of file.statements) {
    const name = ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) ? node.name?.text
      : ts.isVariableStatement(node) ? node.declarationList.declarations[0].name.getText(file)
      : undefined;
    if (name && names.includes(name)) found.set(name, node.getText(file));
  }
  assert.deepEqual(names.filter((name) => !found.has(name)), [], `${component} is missing declarations`);
  const code = ts.transpileModule([...found.values()].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const variables = [...state.matchAll(/(\w+) =/g)].map((m) => m[1]);
  const accessors = variables.map((v) => `get ${v}() { return ${v}; }, set ${v}(value) { ${v} = value; },`).join('');
  return new Function(...Object.keys(env), `${state ? `let ${state};` : ''}\n${code}\nreturn { ${[...found.keys()].join(', ')}, ${accessors} };`)(...Object.values(env));
}

const within = <T>(ms: number, label: string, run: () => T): T => {
  const started = performance.now();
  const result = run();
  const took = performance.now() - started;
  assert.ok(took < ms, `${label} took ${Math.round(took)} ms`);
  return result;
};

function receivePage(options: { hash?: string; vault?: (fragment: string) => Promise<string | null> } = {}) {
  const location = { hash: options.hash ?? '', pathname: '/u/', search: '', replace() {} };
  const addresses: string[] = [];
  const session = new Map<string, string>();
  const env = {
    window: { location },
    history: {
      replaceState(_state: unknown, _title: string, url: string) {
        addresses.push(url);
        location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : '';
      },
    },
    sessionStorage: { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v) },
    resetOpenResult() {},
    setProgress() {},
    t: (_dict: unknown, key: string) => key,
    dict: {},
    isCapsuleFragment,
    parseShareFragment,
    splitShareKey,
    viewOnceMarker,
    parseShareDrop,
    loadSharePassword: options.vault ?? (async () => null),
  };
  const page = componentScope('DecryptForm', [
    'safeDecode', 'showFragment', 'forgetShare', 'resetReceiveState', 'installFragment', 'openLinkFromHash', 'selectFile',
    'tryLoadShareDrop', 'acceptDroppedPickFile', 'isLikelyImageFile', 'acceptFragment', 'fillPasswordFromPasskey',
    'markViewOnceConsumed', 'alreadyBurned',
  ], env, [
    'hashPayload = ""', 'hasHash = false', 'password = ""', 'keyPassword = ""', 'linkCarriedKey = false', 'error = ""', 'burnedNotice = ""',
    'linkDraft = ""', 'linkError = ""', 'encryptedFile = null', 'stegoFile = null', 'entryMode = "pick"', 'senderChecked = false',
    'openedSender = null', 'loading = false', 'passkeyLoading = false',
  ].join(', '));
  return { page, location, addresses, session };
}

const keyed = (payload: string, extra: { burn?: boolean } = {}) => formatShareFragment({ payload, ...extra, key: encodeShareKey('hunter2 horse') });

test('a password carried in a link leaves the address bar on every way in', async () => {
  const fragment = keyed('abcdef', { burn: true });
  const drop = new File([encodeShareDrop(fragment)], 'share.encryptclick.json', { type: 'application/json' });
  const intakes: [string, (view: ReturnType<typeof receivePage>) => unknown][] = [
    ['hashchange', ({ page, location }) => { location.hash = `#${fragment}`; page.openLinkFromHash(); }],
    ['encoded hashchange', ({ page, location }) => { location.hash = `#${encodeURIComponent(fragment)}`; page.openLinkFromHash(); }],
    ['pasted link', ({ page }) => page.acceptFragment(fragment)],
    ['offline drop', ({ page }) => page.acceptDroppedPickFile(drop)],
  ];
  for (const [name, intake] of intakes) {
    const view = receivePage();
    await intake(view);
    assert.equal(view.page.password, 'hunter2 horse', name);
    assert.equal(view.page.linkCarriedKey, true, name);
    assert.equal(view.page.hashPayload, 'v=2&b=1&p=abcdef', name);
    assert.equal(decodeURIComponent(view.location.hash), '#v=2&b=1&p=abcdef', name);
    assert.doesNotMatch(decodeURIComponent(view.addresses.join()), /k=/, name);
  }

  const busy = receivePage();
  busy.page.loading = true;
  busy.location.hash = `#${fragment}`;
  busy.page.openLinkFromHash();
  assert.equal(busy.page.hashPayload, '');
  assert.doesNotMatch(decodeURIComponent(busy.location.hash), /k=/);
});

test('a keyless link stays in the address bar so a reload still finds it', () => {
  const view = receivePage({ hash: '#v=2&x=1999999999&p=abcdef' });
  view.page.openLinkFromHash();
  assert.equal(view.page.hashPayload, 'v=2&x=1999999999&p=abcdef');
  assert.equal(view.location.hash, '#v=2&x=1999999999&p=abcdef');
  assert.deepEqual(view.addresses, []);
});

test('nothing from one share reaches the next, however the next one arrives', async () => {
  const drop = new File([encodeShareDrop('second')], 'next.json', { type: 'application/json' });
  const changes: [string, (view: ReturnType<typeof receivePage>) => unknown][] = [
    ['hashchange', ({ page, location }) => { location.hash = '#second'; page.openLinkFromHash(); }],
    ['pasted link', ({ page }) => page.acceptFragment('second')],
    ['offline drop', ({ page }) => page.acceptDroppedPickFile(drop)],
    ['encrypted file', ({ page }) => page.acceptDroppedPickFile(new File(['x'], 'file.enc'))],
    ['image', ({ page }) => page.selectFile(new File(['x'], 'a.png', { type: 'image/png' }), 'stego')],
    ['removed file', ({ page }) => page.selectFile(null, 'encrypted')],
  ];
  for (const [name, change] of changes) {
    const view = receivePage();
    view.page.acceptFragment(keyed('first'));
    view.page.burnedNotice = 'burned';
    view.page.keyPassword = 'identity';
    view.page.openedSender = {};
    await change(view);
    assert.deepEqual(
      [view.page.password, view.page.keyPassword, view.page.linkCarriedKey, view.page.burnedNotice, view.page.openedSender],
      ['', '', false, '', null],
      name,
    );
    assert.notEqual(view.page.hashPayload, 'first', name);
    if (!view.page.hasHash) assert.equal(view.location.hash, '', name);
  }
});

test('a view-once share drops its password and stays opened under any spelling', async () => {
  const view = receivePage();
  view.page.acceptFragment(keyed('abcdef', { burn: true }));
  await view.page.markViewOnceConsumed(view.page.hashPayload);
  assert.deepEqual([view.page.password, view.page.hashPayload, view.page.hasHash, view.location.hash], ['', '', false, '']);
  for (const again of ['abcdef', 'v=2&p=abcdef&b=1', 'v=2&x=1999999999&zz=1&p=abcdef']) assert.equal(await view.page.alreadyBurned(again), true, again);
  assert.equal(await view.page.alreadyBurned('abcdeg'), false);
  assert.ok([...view.session.keys()].every((key) => WIPE_SS_PREFIXES.some((prefix) => key.startsWith(prefix))));
});

test('view-once markers are one per payload and never hold the password', async () => {
  const long = 'A'.repeat(80);
  const marker = await viewOnceMarker(`${long}BB`);
  assert.notEqual(marker, await viewOnceMarker(`${long}CC`));
  const key = encodeShareKey('hunter2 horse');
  assert.equal(await viewOnceMarker(`v=2&k=${key}&p=${long}BB`), marker);
  assert.equal(await viewOnceMarker(`v=2&p=${long}BB&future=1`), marker);
  assert.doesNotMatch(marker!, new RegExp(key.slice(0, 8)));
  assert.match(marker!, /^encrypt-click:once:[0-9a-f]{64}$/);
  assert.equal(await viewOnceMarker('QQ'), await viewOnceMarker('QR'), 'unused base64 bits spell the same payload');
  assert.equal(await viewOnceMarker('c=abc'), null);
});

test('splitting off the key keeps the rest of the fragment', () => {
  assert.deepEqual(splitShareKey('abc'), { fragment: 'abc', password: null });
  assert.deepEqual(splitShareKey(keyed('abc')), { fragment: 'v=2&p=abc', password: 'hunter2 horse' });
  assert.deepEqual(parseShareFragment('v=2&p=abc'), { payload: 'abc' });
  assert.deepEqual(splitShareKey('v=2&k=%%%&p=abc'), { fragment: 'v=2&p=abc', password: null });
});

test('a passkey answer is dropped once another share is on screen', async () => {
  let release: (value: string | null) => void = () => {};
  const view = receivePage({ vault: () => new Promise((resolve) => { release = resolve; }) });
  view.page.acceptFragment('first');
  const pending = view.page.fillPasswordFromPasskey();
  view.page.acceptFragment('second');
  release('first password');
  await pending;
  assert.deepEqual([view.page.password, view.page.error, view.page.passkeyLoading], ['', '', false]);

  const same = view.page.fillPasswordFromPasskey();
  release('second password');
  await same;
  assert.equal(view.page.password, 'second password');
});

const preview = () => componentScope('DecryptForm', [
  'ZIP_ENTRY_LIMIT', 'ZIP_NAME_LIMIT', 'ZIP_DEPTH_LIMIT', 'ZIP_NODE_LIMIT', 'buildZipTree', 'parseZipDirectory', 'escapeHtml', 'words',
  'DECIMAL', 'VARIABLE', 'syntaxes', 'stickyEnd', 'cssNameEnd', 'tokenEnd', 'tokenizeAndHighlight',
]);

function zipDirectory(names: string[]): Uint8Array {
  const records = names.map((name) => {
    const bytes = new TextEncoder().encode(name);
    const record = new Uint8Array(46 + bytes.length);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint32(24, 7, true);
    view.setUint16(28, bytes.length, true);
    record.set(bytes, 46);
    return record;
  });
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(10, names.length, true);
  return new Uint8Array(Buffer.concat([...records, end]));
}

test('the ZIP preview lists folders once and in order', () => {
  const { parseZipDirectory, buildZipTree } = preview();
  const listing = parseZipDirectory(zipDirectory(['b.txt', 'a/', 'a/c/d.txt', 'a/c/e.txt']));
  assert.equal(listing.truncated, false);
  const tree = buildZipTree(listing.entries);
  assert.equal(tree.truncated, false);
  assert.deepEqual(tree.nodes.map((n: any) => [n.label, n.depth, n.isDir, n.size]), [
    ['a', 0, true, 0], ['c', 1, true, 0], ['d.txt', 2, false, 7], ['e.txt', 2, false, 7], ['b.txt', 0, false, 7],
  ]);
});

test('hostile ZIP directories are cut off at fixed limits', () => {
  const { parseZipDirectory, buildZipTree } = preview();
  const slashes = within(500, 'long name', () => parseZipDirectory(zipDirectory(['/'.repeat(65535), 'ok.txt'])));
  assert.deepEqual([slashes.entries.map((e: any) => e.name), slashes.truncated], [['ok.txt'], true]);

  const many = parseZipDirectory(zipDirectory(Array.from({ length: 1500 }, (_, i) => `f${i}`)));
  assert.deepEqual([many.entries.length, many.truncated], [1000, true]);

  const deep = buildZipTree(parseZipDirectory(zipDirectory([`${'d/'.repeat(200)}x`, 'ok'])).entries);
  assert.deepEqual([deep.nodes.length, deep.truncated], [1, true]);

  const wide = parseZipDirectory(zipDirectory(Array.from({ length: 1000 }, (_, i) => `${i}/${'d/'.repeat(30)}x`)));
  const tree = within(1000, 'node limit', () => buildZipTree(wide.entries));
  assert.deepEqual([tree.nodes.length, tree.truncated], [2000, true]);
});

test('code previews highlight each language and escape what they show', () => {
  const { tokenizeAndHighlight } = preview();
  const marked = (text: string, language: string) => [...tokenizeAndHighlight(text, language).matchAll(/<span class="decrypt-code-(\w+)">(.*?)<\/span>/gs)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(marked('const a = "x\\"y"; // n\n/* b */ `t` 1.5', 'javascript'),
    ['keyword:const', 'string:&quot;x\\&quot;y&quot;', 'comment:// n', 'comment:/* b */', 'string:`t`', 'number:1.5']);
  assert.deepEqual(marked('<!-- c --><a href="x">t</a>', 'html'), ['comment:&lt;!-- c --&gt;', 'tag:&lt;a href=&quot;x&quot;&gt;', 'tag:&lt;/a&gt;']);
  assert.deepEqual(marked('{"a": true, "n": -2e3}', 'json'), ['string:&quot;a&quot;', 'keyword:true', 'string:&quot;n&quot;', 'number:-2e3']);
  assert.deepEqual(marked('def f(): return """d""" # c', 'python'), ['keyword:def', 'keyword:return', 'string:&quot;&quot;&quot;d&quot;&quot;&quot;', 'comment:# c']);
  assert.deepEqual(marked('SELECT x FROM t -- c', 'sql'), ['keyword:SELECT', 'keyword:FROM', 'comment:-- c']);
  assert.deepEqual(marked('echo "$HOME" $x 2', 'bash'), ['keyword:echo', 'string:&quot;$HOME&quot;', 'keyword:$x', 'number:2']);
  assert.deepEqual(marked('.a { margin: 10px 50%; }\nb {color: #fff}', 'css'),
    ['token:.a', 'keyword:margin', 'number:10px', 'number:50', 'keyword:b', 'keyword:color', 'comment:#fff']);
  assert.equal(tokenizeAndHighlight('<img src=x onerror=1>', 'text').includes('<img'), false);
});

test('unclosed delimiters cannot stall a code preview', () => {
  const { tokenizeAndHighlight } = preview();
  const filled = (unit: string, head = '') => (head + unit.repeat(Math.ceil(100_000 / unit.length))).slice(0, 100_000);
  const cases: Record<string, string[]> = {
    html: [filled('<!--'), filled('<a'), filled('\\"', '"')],
    javascript: [filled('/* '), filled('/*x'), filled("\\'", "'"), filled('\\`', '`')],
    json: [`${'1'.repeat(99_999)}a`, filled('1.')],
    python: [filled('"""\\'), filled("'''x")],
    php: [filled('/*'), filled('$')],
    sql: [filled('/*'), filled('-')],
    css: [filled('a'), filled(' ', '{'), filled('a\n \n'), filled('-'), filled('.'), filled(';a ')],
    bash: [filled('"\\'), filled('$')],
  };
  for (const [language, payloads] of Object.entries(cases)) {
    for (const [i, payload] of payloads.entries()) within(1500, `${language} #${i}`, () => tokenizeAndHighlight(payload, language));
  }
});

const textPreview = () => componentScope('DecryptForm', [
  'escapeHtml', 'words', 'DECIMAL', 'VARIABLE', 'syntaxes', 'stickyEnd', 'cssNameEnd', 'tokenEnd', 'tokenizeAndHighlight',
  'TEXT_PREVIEW_LIMIT', 'JSON_TOKEN', 'JSON_VALUE', 'indentJson', 'prepareTextualPreview', 'extensionFromName', 'plainTextExtensions', 'codeExtensions', 'codeLanguageMap', 'isProbablyText',
], {}, "previewTruncated = false, previewType = 'none', openedCodeHtml = '', openedCodeLanguage = '', openedText = ''");

test('a JSON preview is indented the usual way', () => {
  const { indentJson } = textPreview();
  for (const value of [{}, [], 'a "quoted" \\ \n, {x: [1]}', -1.5e3, null, { a: [], b: {}, c: [1, 'x,]', { d: true }], 'e:}': { f: [[null]] } }, [[[]], [{}], '']]) {
    assert.deepEqual(indentJson(JSON.stringify(value)), { pretty: JSON.stringify(value, null, 2), truncated: false });
    assert.equal(indentJson(JSON.stringify(value, null, 7)).pretty, JSON.stringify(value, null, 2));
  }
});

test('a deep or large JSON file cannot stall the preview', () => {
  const nested = (depth: number, size: number) => `${'['.repeat(depth)}${'1,'.repeat(size / 2 - depth)}1${']'.repeat(depth)}`;
  const shown = (text: string) => {
    const view = textPreview();
    within(1500, `${text.slice(0, 8)} (${text.length})`, () => assert.equal(view.prepareTextualPreview(new TextEncoder().encode(text), 'x.json'), true));
    assert.equal(view.previewType, 'code');
    return { plain: view.openedCodeHtml.replace(/<[^>]*>/g, '').length, truncated: view.previewTruncated, html: view.openedCodeHtml };
  };
  for (const text of [nested(2000, 200_000), nested(3000, 199_990), nested(1000, 4_000_000), '['.repeat(5_000_000), `"${'\\'.repeat(1_000_000)}`, '{"a":'.repeat(500_000)]) {
    const { plain, truncated } = shown(text);
    assert.ok(plain <= 200_000 * 6, String(plain));
    assert.equal(truncated, true);
  }
  const small = shown('{"a":1}');
  assert.deepEqual([small.truncated, small.html.includes('\n')], [false, true]);
  assert.equal(shown('{"a":1').html.includes('\n'), false, 'broken JSON is shown as it is');
});

test('a large file that is not one JSON document is shown as it is', () => {
  const shown = (text: string) => {
    const view = textPreview();
    assert.equal(view.prepareTextualPreview(new TextEncoder().encode(text), 'x.json'), true);
    assert.deepEqual([view.previewType, view.previewTruncated], ['code', true]);
    return view.openedCodeHtml.replace(/<[^>]*>/g, '').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
  };
  const rows = '{"a": 1, "b": [true, null]},\n'.repeat(20_000);
  for (const text of [
    '{"a": 1}\n'.repeat(40_000),
    '"a"\n'.repeat(80_000),
    `// a plain note with words\n[${rows}{}]`,
    `[ //note\n${rows}{}]`,
    `[${rows.slice(0, 3000)} // last, one\n${rows}{}]`,
    `/* note */ [${rows}{}]`,
    `{ key: 'two  words', "rows": [${rows}{}]}`,
  ]) assert.equal(shown(text), text.slice(0, 200_000), text.slice(0, 30));

  const { indentJson } = textPreview();
  const whole = '{"a":[true,-1.5e+3,"x y"]}';
  for (let end = 1; end <= whole.length; end++) {
    assert.equal(indentJson(whole.slice(0, end)).pretty.replace(/\s/g, ''), whole.slice(0, end).replace(/\s/g, ''), 'a document cut at the limit is still indented');
  }
  assert.match(shown(`[${rows}{}]`), /^\[\n  \{\n    "a": 1,\n/);
});

const SEND_URL = 'https://upload.nolog.cz/download/0123456789abcdef/#c2VjcmV0c2VjcmV0c2VjcmV0';
const OTHER_URL = 'https://upload.nolog.cz/download/fedcba9876543210/#c2VjcmV0c2VjcmV0c2VjcmV0';

async function withFetch<T>(answer: (url: string) => Response, run: (requests: string[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return answer(String(input));
  }) as typeof fetch;
  try { return await run(requests); } finally { globalThis.fetch = original; }
}

function streamed(chunks: number, size: number, state = { cancelled: false, sent: 0 }, delay = 0): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (state.cancelled) return;
      if (state.sent++ < chunks) controller.enqueue(new Uint8Array(size));
      else controller.close();
    },
    cancel() { state.cancelled = true; },
  });
}

test('a download stops at its byte limit and when it stalls or trickles', async () => {
  assert.equal((await readResponseProgress(new Response(streamed(3, 4)), undefined, { maxBytes: 12 })).length, 12);

  const declared = { cancelled: false, sent: 0 };
  await assert.rejects(readResponseProgress(new Response(streamed(3, 4, declared), { headers: { 'Content-Length': '13' } }), undefined, { maxBytes: 12 }), /too large/);
  assert.equal(declared.cancelled, true);

  const endless = { cancelled: false, sent: 0 };
  await assert.rejects(readResponseProgress(new Response(streamed(1e9, 1024, endless)), undefined, { maxBytes: 4096 }), /too large/);
  assert.ok(endless.cancelled && endless.sent < 10);

  await assert.rejects(readResponseProgress(new Response(new ReadableStream({ pull: () => new Promise(() => {}) })), undefined, { timeoutMs: 30 }), /timeout/);
  const trickle = { cancelled: false, sent: 0 };
  await assert.rejects(readResponseProgress(new Response(streamed(1000, 1, trickle, 20)), undefined, { timeoutMs: 100 }), /timeout/);
  assert.equal(trickle.cancelled, true);
});

test('a share cannot repeat or multiply its downloads', async () => {
  assert.deepEqual(downloadSources([SEND_URL, SEND_URL, SEND_URL.replace('/#', '#'), `${SEND_URL}x`, 7, 'nonsense', OTHER_URL, 'https://a.example/3']), [SEND_URL, OTHER_URL]);
  assert.deepEqual(downloadSources('nope'), []);
  const flood = Array.from({ length: 500 }, (_, i) => `https://upload.nolog.cz/download/${String(i).padStart(16, '0')}/#c2VjcmV0c2VjcmV0c2VjcmV0`);
  assert.equal(downloadSources(flood).length, MAX_DOWNLOAD_SOURCES);

  await withFetch(() => new Response(new Uint8Array([1, 2, 3]), { headers: { 'X-Send-Encrypted': 'true' } }), async (requests) => {
    const got = await downloadFirstSource(downloadSources([SEND_URL, SEND_URL, OTHER_URL]));
    assert.deepEqual([got?.url, got?.bytes.length, got?.sendEncrypted, requests.length], [SEND_URL, 3, true, 1]);
  });
  await withFetch(() => new Response('gone', { status: 404 }), async (requests) => {
    assert.equal(await downloadFirstSource([SEND_URL, OTHER_URL]), null);
    assert.equal(requests.length, 2);
    await assert.rejects(downloadFirstSource([SEND_URL], { onResponse: (status) => { throw new Error(`stop ${status}`); } }), /stop 404/);
  });
});

test('failed downloads share one byte budget', async () => {
  await withFetch(() => new Response(streamed(1e9, 1024)), async (requests) => {
    const reasons: string[] = [];
    assert.equal(await downloadFirstSource([SEND_URL, OTHER_URL], { onFailure: (_url, reason) => reasons.push(reason) }, { budget: 4096 }), null);
    assert.equal(requests.length, 1, 'the budget is spent after the first oversize body');
    assert.deepEqual(reasons, ['Body too large']);
  });
  await withFetch(() => new Response(new ReadableStream({ pull: () => new Promise(() => {}) })), async (requests) => {
    assert.equal(await downloadFirstSource([SEND_URL, OTHER_URL], {}, { timeoutMs: 30 }), null);
    assert.equal(requests.length, 2);
  });

  const original = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    asked++;
    init!.signal!.addEventListener('abort', () => reject(new Error('no answer')));
  })) as typeof fetch;
  try {
    assert.equal(await downloadFirstSource([SEND_URL, OTHER_URL], {}, { timeoutMs: 30 }), null);
    assert.equal(asked, 2);
  } finally { globalThis.fetch = original; }
});

async function eceBlob(ikm: Uint8Array, rs: number, plains: Uint8Array[], idlen = 0): Promise<Uint8Array> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const base = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveKey']);
  const derive = (label: string) => crypto.subtle.deriveKey(
    { name: 'HKDF', salt, info: new TextEncoder().encode(`Content-Encoding: ${label}\0`), hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 128 }, true, ['encrypt']);
  const key = await derive('aes128gcm');
  const nonceBase = new Uint8Array(await crypto.subtle.exportKey('raw', await derive('nonce'))).slice(0, 12);
  const header = new Uint8Array(21 + idlen);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, rs);
  header[20] = idlen;
  const records = await Promise.all(plains.map(async (plain, seq) => {
    const iv = nonceBase.slice();
    const view = new DataView(iv.buffer);
    view.setUint32(8, (view.getUint32(8) ^ seq) >>> 0);
    return new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new Uint8Array([...plain, seq === plains.length - 1 ? 2 : 1])));
  }));
  return new Uint8Array(Buffer.concat([header, ...records]));
}

test('the Send layer opens real uploads and refuses crafted record layouts', async () => {
  const data = crypto.getRandomValues(new Uint8Array(65536)).slice(0, 65536);
  const big = new Uint8Array(data.length * 3 + 5);
  big.set(data, data.length);
  for (const plain of [new Uint8Array([7]), big]) {
    const upload = await prepareSendUpload(plain, 'share.bin');
    const url = `https://upload.nolog.cz/download/0123456789abcdef/#${upload.secretB64}`;
    assert.deepEqual(await decryptSendBlob(upload.encryptedBytes, url), plain);
    await assert.rejects(decryptSendBlob(upload.encryptedBytes.subarray(0, 21), url), /Truncated/);
  }

  const ikm = new TextEncoder().encode('secretsecretsecr');
  const url = `https://upload.nolog.cz/download/0123456789abcdef/#${Buffer.from(ikm).toString('base64url')}`;
  const one = new Uint8Array([9]);
  assert.deepEqual(await decryptSendBlob(await eceBlob(ikm, 1024, [one]), url), one);
  await assert.rejects(decryptSendBlob(await eceBlob(ikm, 18, [one, one, one]), url), /record size too small/);
  await assert.rejects(decryptSendBlob(await eceBlob(ikm, 1024, [one], 4), url), /key id/);
  await assert.rejects(decryptSendBlob(await eceBlob(ikm, 65536, []), url), /Truncated/);
  const flood = new Uint8Array(21 + 4097 * 1024);
  new DataView(flood.buffer).setUint32(16, 1024);
  await assert.rejects(decryptSendBlob(flood, url), /Too many ECE records/);
});

test('a chunked file is measured before its plaintext is allocated', async () => {
  const fileKey = createFileKey();
  for (const chunkSize of [4 * 1024 * 1024, 1]) {
    const size = MAX_LEGACY_CHUNKED_PLAIN_BYTES;
    const envelope = await sealChunkManifest({ name: 'x', size, chunkSize, chunks: size / chunkSize }, fileKey, 'correct horse');
    const before = process.memoryUsage().arrayBuffers;
    await assert.rejects(openChunkedFile(envelope, 'correct horse'), chunkSize === 1 ? /Invalid chunked envelope/ : /Truncated chunked file/);
    assert.ok(process.memoryUsage().arrayBuffers - before < size / 2);
  }
  const envelope = await sealChunkManifest({ name: 'x', size: 3, chunkSize: 4, chunks: 1 }, fileKey, 'correct horse');
  const part = await sealFileChunk(fileKey, 0, new Uint8Array([1, 2, 3]));
  const wire = new Uint8Array(Buffer.concat([envelope, part]));
  assert.deepEqual((await openChunkedFile(wire, 'correct horse')).data, new Uint8Array([1, 2, 3]));
  await assert.rejects(openChunkedFile(new Uint8Array([...wire, 0]), 'correct horse'), /Trailing/);
});

const capsules = () => componentScope('TimeCapsule', [
  'MAX_TOKEN_CHARS', 'MAX_CAPSULE_BYTES', 'B64URL_RE', 'fromB64Url', 'gunzipBytes', 'tryDecodeCapsule',
], { readLimited, trimTrailing });

const capsuleToken = (value: unknown) => Buffer.from(gzipSync(JSON.stringify(value))).toString('base64url');

test('only v2 capsule tokens decode, and they are bounded before and after decompression', async () => {
  const { tryDecodeCapsule, MAX_TOKEN_CHARS, MAX_CAPSULE_BYTES } = capsules();
  const v2 = { v: 2, r: 5, t: 6, c: 'bG9jaw', e: 'c2VhbGVk' };
  assert.deepEqual(await tryDecodeCapsule(capsuleToken(v2)), v2);
  assert.equal(await tryDecodeCapsule(capsuleToken({ v: 1, r: 5, t: 6, c: 'locked' })), null);
  assert.equal(await tryDecodeCapsule(capsuleToken({ ...v2, e: '' })), null);
  assert.equal(await tryDecodeCapsule('N4IgLgTg9g'), null);

  const bomb = capsuleToken({ ...v2, e: 'a'.repeat(MAX_CAPSULE_BYTES) });
  assert.ok(bomb.length < 20_000);
  assert.equal(await tryDecodeCapsule(bomb), null);

  assert.equal(await tryDecodeCapsule('A'.repeat(MAX_TOKEN_CHARS + 1)), null);
  const padded = `${'='.repeat(1_000_000)}A`;
  const started = performance.now();
  assert.equal(await tryDecodeCapsule(padded), null);
  assert.ok(performance.now() - started < 3000);
});

test('recipient links that carry a Send secret are never offered to the shortener', () => {
  const share = source('ShareForm');
  const recipients = share.slice(share.indexOf('if (pendingForRecipients) {', share.indexOf('async function uploadAndBuildLink')), share.indexOf('const linkPayload'));
  assert.match(recipients, /shortenableUrl = uploadUrls\.some\(\(url\) => url\.includes\('#'\)\) \? '' : urls\.shortenable;/);
});

function capsulePage(hash: string) {
  const location = { hash, pathname: '/tools/time-capsule', search: '?x=1', reloads: 0, reload() { this.reloads++; } };
  const opened: string[] = [];
  const page = componentScope('TimeCapsule', ['CAPSULE_HASH_RE', 'MAX_TOKEN_CHARS', 'takeCapsuleLink', 'openNextCapsule'], {
    location,
    history: { state: { kept: true }, replaceState(state: unknown, _title: string, url: string) { assert.deepEqual(state, { kept: true }); location.hash = url.slice(url.indexOf('#')); opened.push(url); } },
    decodeShareKey,
    t: (_dict: unknown, key: string) => key,
    dict: {},
    handleDecrypt() { opened.push('decrypt'); },
  }, "mode = 'encrypt', decryptInput = '', decryptError = '', fromLink = false, openPassword = '', linkKey = false");
  return { page, location, opened };
}

test('a capsule link gives up its password before it is opened', () => {
  const { page, location, opened } = capsulePage(`#c=abc&k=${encodeShareKey('hunter2 horse')}`);
  page.takeCapsuleLink();
  assert.deepEqual([page.mode, page.decryptInput, page.openPassword, page.linkKey], ['decrypt', 'abc', 'hunter2 horse', true]);
  assert.equal(location.hash, '#c=abc');
  assert.deepEqual(opened, ['/tools/time-capsule?x=1#c=abc', 'decrypt']);
  assert.match(source('TimeCapsule'), /onMount\(\(\) => \{[^}]*takeCapsuleLink\(\);/);
});

test('a capsule key leaves the address even when the link cannot be opened', () => {
  for (const hash of ['#c=abc&k=_w', `#c=${'A'.repeat(3 * 1024 * 1024 + 1)}&k=abc`, `#c=abc&k=${'A'.repeat(1025)}`]) {
    const { page, location } = capsulePage(hash);
    page.takeCapsuleLink();
    assert.equal(location.hash, hash.slice(0, hash.indexOf('&')));
  }
  const plain = capsulePage('#c=abc');
  plain.page.takeCapsuleLink();
  assert.deepEqual(plain.opened, ['decrypt']);
});

test('a second capsule link in the same tab is taken in like the first', () => {
  const { page, location } = capsulePage('#c=abc&k=abc');
  page.openNextCapsule();
  assert.equal(location.reloads, 1);
  location.hash = '#share-text';
  page.openNextCapsule();
  assert.equal(location.reloads, 1);
  assert.match(source('TimeCapsule'), /<svelte:window on:hashchange=\{openNextCapsule\} \/>/);
});

const shareResult = (uploaded: boolean) => {
  const requested: string[] = [];
  const page = componentScope('ShareForm', ['goToResult', 'shortenLink', 'requestShortUrl'], {
    fetch: async (url: string) => { requested.push(url); return Response.json({ shorturl: 'https://s.example/abc' }); },
    prefersReducedMotion: () => true, haptic() {}, tick: async () => {},
  }, `step = 'processing', shortenableUrl = 'https://x.example/u/?p=abc', shortUrl = '', shortening = false, shortenFailed = false, orbDone = false, resultOpen = false, sealFrom = '', files = [], textInput = 'hi', resultHasTemporaryUpload = ${uploaded}`);
  return { page, requested };
};

test('a message carried in its link reaches the shortener only after a click', async () => {
  const inline = shareResult(false);
  await inline.page.goToResult();
  assert.deepEqual([inline.page.step, inline.requested, inline.page.shortUrl], ['result', [], '']);
  await inline.page.shortenLink();
  assert.deepEqual([inline.requested, inline.page.shortUrl], [['/api/shorten'], 'https://s.example/abc']);

  const upload = shareResult(true);
  await upload.page.goToResult();
  assert.deepEqual(upload.requested, ['/api/shorten']);

  const share = source('ShareForm');
  assert.match(share.slice(share.indexOf('async function encryptInline'), share.indexOf('async function prepareUpload')), /resultHasTemporaryUpload = false;/);
  assert.match(source('../share/ShareResult'), /\{#if shorten\.available && !urls\.short && \(shorten\.failed \|\| !facts\.stored\)\}/);
  assert.match(share, /stored: resultHasTemporaryUpload \}/);
  assert.match(share, /shorten=\{\{ available: !!shortenableUrl, busy: shortening, failed: shortenFailed \}\}\s*onshorten=\{shortenLink\}/);
  assert.match(share, /urls=\{\{ one: shareUrlOne, plain: plainUrl, short: shortUrl, full: fullUrl \}\}/);
});

test('a short link that arrives late never lands on a newer share', async () => {
  const answers: ((response: Response) => void)[] = [];
  const env = {
    fetch: () => new Promise<Response>((resolve) => answers.push(resolve)),
    prefersReducedMotion: () => true, haptic() {}, tick: async () => {}, setProgress() {},
    useGeneratedPassphrase() {}, forgetIdentityKeys() {}, DEFAULT_RETENTION: '7', document: { getElementById: () => null },
  };
  const cleared = [...source('ShareForm').match(/async function reset\(\) \{([\s\S]*?)\n  \}/)![1].matchAll(/^    (\w+) = /gm)].map((m) => m[1]);
  const names = [...new Set([...cleared, 'pendingSigner', 'dropUrl', 'localFileUrl', 'orbDone', 'sealFrom'])];
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  for (const late of [Response.json({ shorturl: 'https://s.example/first' }), new Response('{}', { status: 502 })]) {
    answers.length = 0;
    const page = componentScope('ShareForm', ['goToResult', 'shortenLink', 'requestShortUrl', 'reset'], env, names.map((name) => `${name} = ''`).join(', '));
    page.shortenableUrl = 'https://x.example/u/?p=first';
    await page.goToResult();
    const first = page.shortenLink();
    await page.reset();
    assert.equal(page.shortening, false);

    page.shortenableUrl = 'https://x.example/u/?p=second';
    await page.goToResult();
    const second = page.shortenLink();
    assert.equal(answers.length, 2);
    answers[0](late);
    await first;
    await settled();
    assert.deepEqual([page.shortUrl, page.shortening, page.shortenFailed, answers.length], ['', true, false, 2]);
    answers[1](Response.json({ shorturl: 'https://s.example/second' }));
    await second;
    assert.deepEqual([page.shortUrl, page.shortening, page.shortenFailed], ['https://s.example/second', false, false]);
  }
});

test('the security page says whose code is in the repository right after naming the service', () => {
  for (const locale of ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl']) {
    const text = JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8'))['security.shortening.p1'] as string;
    const sentences = text.split('. ');
    assert.equal(sentences.findIndex((s) => s.includes('workers/shortener')), sentences.findIndex((s) => s.includes('l.encrypt.click')) + 1, locale);
  }
});

test('a no to the check before an upload ends the share there, without a third party and without a failure', async () => {
  for (const calledOff of [true, false]) {
    const asked: string[] = [];
    const page = componentScope('ShareForm', ['CalledOff', 'uploadToHosts'], {
      uploadAndBuildLink: async () => { throw calledOff ? new page.CalledOff() : new Error('no host'); },
      showResult: async () => assert.fail('nothing was sent'), sendHosts: () => [{ id: 'send' }], pickSendInstance: async () => { asked.push('send'); return false; },
      goToConfirm: async () => { asked.push('confirm'); }, focusAction: async () => {}, t: (_dict: unknown, key: string) => key, dict: {},
    }, "sendInstance = null, failedSendHosts = [], sendAllowed = true, error = '', step = 'processing', pendingUploadBytes = 1");
    await page.uploadToHosts([{ id: 'eclk' }]);
    assert.deepEqual(asked, calledOff ? [] : ['send', 'confirm']);
  }
  const share = source('ShareForm');
  assert.match(share, /onCalledOff: \(\) => \{ calledOff = true; \}/);
  assert.match(share, /if \(res\.status === 428\) calledOff = true;/);
});

test('a time lock is refused, never dropped, when the file is too large for a link', async () => {
  const page = componentScope('ShareForm', ['unlockProblem', 'encryptLocal'], {
    t: (_dict: unknown, key: string) => key, dict: {}, setProgress() {},
    resolvePayload: async () => ({ buffer: new Uint8Array(1), filename: 'x' }),
    sealContent: async () => { throw new Error('sealed without the lock'); },
    retentionForUnlock: () => null,
  }, "files = [1], password = 'p', pendingForRecipients = false, pendingLock = { secret: 1 }");
  const later = Date.now() + 3600_000;
  assert.equal(page.unlockProblem('2030-01-01T00:00', later, 'local', '7', 'own'), 'tools.shareForm.options.unlockLocal');
  assert.equal(page.unlockProblem('', null, 'local', '7', 'now'), '');
  assert.equal(page.unlockProblem('', null, 'local', '7', 'own'), 'tools.shareForm.options.unlockLocal');
  assert.equal(page.unlockProblem('', null, 'link', '7', 'own'), 'tools.shareForm.options.unlockMissing', 'a date that was asked for and left empty is not a share without a lock');
  assert.match(source('ShareForm'), /function sendWithoutLock\(\) \{\s*unlockAt = '';\s*laterPick = 'now';/, 'sending without the lock takes the wish for a date back too');
  for (const file of ['../share/ShareLater', '../share/ShareSettings']) assert.doesNotMatch(source(file), /pick = 'now'/, 'neither an emptied date nor a closed dialog takes the choice back');
  assert.equal(page.unlockProblem('2030-01-01T00:00', later, 'link', '7', 'own'), '');
  await assert.rejects(page.encryptLocal(), /options\.unlockLocal/);

  const settings = source('../share/ShareSettings');
  assert.match(settings, /\{#if mode !== 'local' \|\| pick !== 'now'\}\s*<Disclosure[^\n]*\n\s*<ShareLater /, 'a lock that was set stays in sight, so it can be taken off');
  assert.match(settings, /if \(mode === 'local'\) return t\(dict, 'tools\.shareForm\.options\.unlockLocal'\);/);
});

test('sending the password separately takes it out of every link on the result', () => {
  const share = source('ShareForm');
  const derive = (name: string) => share.match(new RegExp(`\\$: ${name} = (.*);`))![1];
  const full = new Function('withShareKey', 'sendSeparately', `const resultRecipients = [], resultUrl = 'https://x.example/u/#abc', resultPass = 'hunter2';
    const oneLink = ${derive('oneLink')}; return ${derive('fullUrl')};`);
  assert.match(full(withShareKey, false), /[#&]k=/);
  assert.equal(full(withShareKey, true), 'https://x.example/u/#abc');
  const tag = (text: string, name: string) => text.slice(text.indexOf(`<${name}`), text.indexOf('/>', text.indexOf(`<${name}`)));
  assert.match(tag(share, 'ShareResult'), /bind:separate=\{sendSeparately\}/);
  assert.match(tag(source('../share/ShareResult'), 'HandOff'), /bind:separate\s/);
  assert.match(tag(share, 'ShareSettings'), /bind:separate=\{sendSeparately\}/);
  assert.match(source('../share/ShareSettings'), /<Check [^\n]*bind:checked=\{separate\} \/>/);
});
