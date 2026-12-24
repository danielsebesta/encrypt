import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { SHARE_INBOX, SHARE_MAX_AGE_MS, SHARE_MAX_FILES, composeSharedText, holdShare, parseSharedMeta, safeFileName, sharedIdInHash, takeSharedContent } from '../src/lib/shareTarget';
import { createApp } from '../src/server/app';
import type { Platform } from '../src/platform/types';

const NOW = 1_800_000_000_000;

test('the manifest posts shared files and text to the path the service worker handles', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/site.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.share_target.action, '/share-target');
  assert.equal(manifest.share_target.method, 'POST');
  assert.equal(manifest.share_target.enctype, 'multipart/form-data');
  assert.deepEqual(manifest.share_target.params.files, [{ name: 'files', accept: ['*/*'] }]);
  assert.equal(manifest.prefer_related_applications, false);
  assert.ok(Array.isArray(manifest.screenshots) && manifest.screenshots.length >= 3);
  const shots = manifest.screenshots as { form_factor?: string }[];
  assert.ok(shots.some((shot) => shot.form_factor === 'wide'));
  assert.ok(shots.filter((shot) => shot.form_factor === 'narrow').length >= 2);
  const worker = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.ok(worker.includes(`'${SHARE_INBOX}'`));
  assert.ok(worker.includes("'/share-target'"));
  assert.ok(worker.includes("cache.add('/app')"));
  assert.ok(worker.includes('navigateWithAppFallback'));
  assert.ok(!SHARE_INBOX.startsWith('encrypt-'));
});

test('shared metadata is accepted only while fresh and well formed', () => {
  const meta = { at: NOW - 1000, title: 'T', text: 'x', url: 'https://example.test/', files: [{ name: 'a.pdf', type: 'application/pdf' }] };
  assert.deepEqual(parseSharedMeta(meta, NOW), meta);
  assert.equal(parseSharedMeta({ ...meta, at: NOW - SHARE_MAX_AGE_MS - 1 }, NOW), null);
  assert.equal(parseSharedMeta({ ...meta, at: NOW + 120_000 }, NOW), null);
  assert.equal(parseSharedMeta({ ...meta, at: 'soon' }, NOW), null);
  assert.equal(parseSharedMeta(null, NOW), null);
  assert.equal(parseSharedMeta('{}', NOW), null);
  assert.deepEqual(parseSharedMeta({ at: NOW, title: 5, files: 'no' }, NOW), { at: NOW, title: '', text: '', url: '', files: [] });
});

test('shared file names lose paths and control characters and the list is capped', () => {
  assert.equal(safeFileName('C:\\Users\\me\\report.pdf', 0), 'report.pdf');
  assert.equal(safeFileName('../../etc/passwd', 0), 'passwd');
  assert.equal(safeFileName('a\u0000b\nc.txt', 0), 'abc.txt');
  assert.equal(safeFileName('..', 2), 'shared-3');
  assert.equal(safeFileName('', 0), 'shared-1');
  assert.equal(safeFileName('x'.repeat(400), 0).length, 255);
  const many = parseSharedMeta({ at: NOW, files: Array.from({ length: SHARE_MAX_FILES + 5 }, () => ({ name: 'f', type: 3 })) }, NOW);
  assert.equal(many?.files.length, SHARE_MAX_FILES);
  assert.deepEqual(many?.files[0], { name: 'f', type: '' });
});

test('title, text and link become one message without repeating each other', () => {
  assert.equal(composeSharedText({ title: 'Page', text: '', url: 'https://example.test/a' }), 'Page\nhttps://example.test/a');
  assert.equal(composeSharedText({ title: '', text: 'Look https://example.test/a', url: 'https://example.test/a' }), 'Look https://example.test/a');
  assert.equal(composeSharedText({ title: 'Note', text: 'Note', url: '' }), 'Note');
  assert.equal(composeSharedText({ title: '  ', text: ' hello ', url: '' }), 'hello');
  assert.equal(composeSharedText({ title: '', text: '', url: '' }), '');
});

test('without the service worker the server drops the shared body and sends the visitor to the app files tab', async () => {
  let rendered = false;
  let budgeted = false;
  const platform: Platform = {
    env: {},
    clientIp: () => '2001:db8::1',
    budget: async () => { budgeted = true; return true as never; },
    blobs: {
      put: async () => {},
      get: async () => null,
      delete: async () => {},
      beginMultipart: async () => {},
      putPart: async () => {},
      completeMultipart: async () => {},
    },
    realtime: async () => new Response(null, { status: 426 }),
    waitUntil: () => {},
  };
  const app = createApp(platform);
  let pulled = false;
  for (const path of ['/share-target', '/share-target/', '/Share-Target']) {
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulled = true; controller.enqueue(new TextEncoder().encode('secret')); controller.close(); } }, { highWaterMark: 0 });
    const res = await app.fetch(new Request(`https://example.test${path}`, { method: 'POST', body, duplex: 'half', headers: { 'Content-Type': 'multipart/form-data; boundary=x' } } as RequestInit), async () => { rendered = true; return new Response('page'); });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('Location'), 'https://example.test/app?tab=files');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
  }
  assert.equal(pulled, false);
  assert.equal(rendered, false);
  assert.equal(budgeted, false);
});

test('the installed app opens .enc files on the receive page and follows the device orientation', () => {
  const manifest = JSON.parse(readFileSync(new URL('../public/site.webmanifest', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.file_handlers.map((h: { action: string; accept: Record<string, string[]> }) => [h.action, h.accept]), [['/u', { 'application/octet-stream': ['.enc'] }]]);
  assert.equal(manifest.orientation, undefined);
  const decrypt = readFileSync(new URL('../src/components/tools/DecryptForm.svelte', import.meta.url), 'utf8');
  assert.match(decrypt, /launchQueue\?\.setConsumer/);
});

function memoryCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const base = 'https://example.test';
  return {
    waiting: () => [...(stores.get(SHARE_INBOX)?.keys() ?? [])],
    has: async (name: string) => stores.has(name),
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        put: async (path: string, response: Response) => { store.set(new URL(path, base).pathname, response); },
        match: async (path: string) => store.get(new URL(path, base).pathname)?.clone(),
        keys: async () => [...store.keys()].map((path) => ({ url: `${base}${path}` })),
        delete: async (key: { url: string }) => store.delete(new URL(key.url).pathname),
      };
    },
  };
}

function sizedFile(size: number, name = 'a.txt'): File {
  const file = new File(['data'], name, { type: 'text/plain' });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}

function memoryLocks() {
  const held = new Map<string, Promise<void>>();
  return {
    query: async () => ({ held: [...held.keys()].map((name) => ({ name, mode: 'exclusive' })), pending: [] }),
    request: async (name: string, work: () => Promise<void>) => { const done = work(); held.set(name, done); await done; held.delete(name); },
  };
}

function shareWorker(caches: ReturnType<typeof memoryCaches>, now = Date.now(), locks?: ReturnType<typeof memoryLocks>, clients?: { get(id: string): Promise<unknown> }) {
  const listeners: Record<string, (event: unknown) => void> = {};
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    URL, Response, caches, crypto, setTimeout,
    Date: { now: () => now++ },
    self: { navigator: { locks }, clients, location: { origin: 'https://example.test' }, addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; } },
  });
  return async (text: string, { referrer = '', origin = '', mode = 'navigate', destination = 'document', size = 4, name = 'a.txt', client = '' } = {}): Promise<Response> => {
    const form = new FormData();
    form.set('text', text);
    form.append('files', sizedFile(size, name));
    let answer: Promise<Response> | undefined;
    listeners.fetch({
      resultingClientId: client,
      request: { url: 'https://example.test/share-target', method: 'POST', mode, destination, referrer, headers: new Headers(origin ? { origin } : {}), formData: async () => form },
      respondWith: (response: Promise<Response>) => { answer = response; },
    });
    return await answer!;
  };
}

const openedId = (response: Response) => sharedIdInHash(new URL(response.headers.get('Location')!).hash);

function hold(locks: ReturnType<typeof memoryLocks> | undefined, displayMode: string, id: string): () => void {
  const scope = globalThis as any;
  const saved = { navigator: Object.getOwnPropertyDescriptor(scope, 'navigator'), matchMedia: Object.getOwnPropertyDescriptor(scope, 'matchMedia') };
  Object.defineProperty(scope, 'navigator', { value: { locks }, configurable: true });
  Object.defineProperty(scope, 'matchMedia', { value: (query: string) => ({ matches: query.includes(`(display-mode: ${displayMode})`) }), configurable: true });
  try {
    return holdShare(id);
  } finally {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(scope, name, descriptor);
      else delete scope[name];
    }
  }
}

async function take(caches: ReturnType<typeof memoryCaches>, displayMode: string, id: string) {
  const scope = globalThis as any;
  const saved = { caches: Object.getOwnPropertyDescriptor(scope, 'caches'), matchMedia: Object.getOwnPropertyDescriptor(scope, 'matchMedia') };
  Object.defineProperty(scope, 'caches', { value: caches, configurable: true });
  Object.defineProperty(scope, 'matchMedia', { value: (query: string) => ({ matches: query.includes(`(display-mode: ${displayMode})`) }), configurable: true });
  try {
    return await takeSharedContent(id);
  } finally {
    for (const [name, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(scope, name, descriptor);
      else delete scope[name];
    }
  }
}

test('a share sheet launch reaches the form in every window the installed app can have', async () => {
  const launches = [{}, { origin: 'null' }, { referrer: 'android-app://com.example.gallery/' }, { origin: 'https://example.test' }];
  for (const launch of launches) {
    for (const mode of ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay']) {
      const caches = memoryCaches();
      const response = await shareWorker(caches)('from the phone', launch);
      assert.equal(response.status, 303);
      assert.match(response.headers.get('Location')!, /^https:\/\/example\.test\/app\?tab=files#share=\d{13}-[0-9a-f-]{36}$/);
      const shared = await take(caches, mode, openedId(response));
      assert.equal(shared?.text, 'from the phone');
      assert.deepEqual(shared?.files.map(file => file.name), ['a.txt']);
      assert.deepEqual(caches.waiting(), []);
    }
  }
});

test('a form on another website cannot replace a waiting share', async () => {
  const caches = memoryCaches();
  const post = shareWorker(caches);
  const mine = openedId(await post('mine'));
  for (const from of [
    { referrer: 'https://other.example/page' }, { origin: 'https://other.example' }, { origin: 'http://example.test' },
    { destination: 'iframe' }, { mode: 'cors', destination: '' },
  ]) {
    const response = await post('theirs', from);
    assert.equal(response.status, 303);
    assert.equal(openedId(response), '');
  }
  assert.equal((await take(caches, 'standalone', mine))?.text, 'mine');
});

test('a website that hides itself neither replaces a waiting share nor gets its own shown when the app is opened', async () => {
  const caches = memoryCaches();
  const post = shareWorker(caches);
  const mine = openedId(await post('mine', { origin: 'null' }));
  const theirs = openedId(await post('theirs', { origin: 'null' }));
  assert.equal(await take(caches, 'standalone', ''), null);
  assert.equal(await take(caches, 'browser', theirs), null);
  assert.equal(await take(caches, 'standalone', theirs), null);
  assert.equal((await take(caches, 'standalone', mine))?.text, 'mine');
  assert.deepEqual(caches.waiting(), []);
});

test('shares nobody opened are removed once they are old, and only a few wait at once', async () => {
  const caches = memoryCaches();
  const old = openedId(await shareWorker(caches, Date.now() - SHARE_MAX_AGE_MS - 60_000)('old'));
  assert.equal(await take(caches, 'standalone', ''), null);
  assert.deepEqual(caches.waiting(), []);
  assert.equal(await take(caches, 'standalone', old), null);
  await shareWorker(caches, Date.now() - SHARE_MAX_AGE_MS - 60_000)('old');
  const post = shareWorker(caches);
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) ids.push(openedId(await post(`share ${i}`)));
  assert.deepEqual([...new Set(caches.waiting().map((path) => path.split('/')[2]))].sort(), ids.slice(-5));
  assert.equal((await take(caches, 'standalone', ids[7]))?.text, 'share 7');
});

test('a share an open app window waits to show is not pushed out by any number of others', async () => {
  const caches = memoryCaches();
  const locks = memoryLocks();
  const post = shareWorker(caches, Date.now(), locks);
  const waiting = () => [...new Set(caches.waiting().map((path) => path.split('/')[2]))];
  const mine = openedId(await post('mine'));
  const release = hold(locks, 'standalone', mine);
  const flood = async () => {
    for (let i = 0; i < 12; i++) {
      const theirs = openedId(await post(`theirs ${i}`, { origin: 'null' }));
      hold(locks, 'browser', theirs);
    }
  };
  await flood();
  assert.ok(waiting().includes(mine));
  assert.equal(waiting().length, 6);
  assert.equal((await take(caches, 'standalone', mine))?.text, 'mine');
  const abandoned = openedId(await post('abandoned'));
  hold(locks, 'standalone', abandoned)();
  release();
  await flood();
  assert.ok(!waiting().includes(abandoned));
  assert.equal(waiting().length, 5);
});

test('a share whose page is still loading is not pushed out by shares whose pages are gone', async () => {
  const caches = memoryCaches();
  const loading = new Set(['mine']);
  const post = shareWorker(caches, Date.now(), memoryLocks(), {
    get: (id) => loading.has(id) ? new Promise(() => {}) : Promise.resolve(id === 'open' ? { id } : undefined),
  });
  const mine = openedId(await post('mine', { client: 'mine' }));
  const open = openedId(await post('open', { client: 'open' }));
  for (let i = 0; i < 12; i++) await post(`theirs ${i}`, { origin: 'null', client: `theirs ${i}` });
  const waiting = new Set(caches.waiting().map((path) => path.split('/')[2]));
  assert.ok(waiting.has(mine) && waiting.has(open));
  assert.equal(waiting.size, 5);
  assert.equal((await take(caches, 'standalone', mine))?.text, 'mine');
});

test('names and types of shared files count towards the size of a share', async () => {
  const caches = memoryCaches();
  const response = await shareWorker(caches)('', { size: 256 * 1024 * 1024 - 1000, name: 'x'.repeat(2000) });
  assert.equal(openedId(response), '');
  assert.deepEqual(caches.waiting(), []);
});

test('waiting shares work without the Web Locks API', async () => {
  assert.doesNotThrow(() => hold(undefined, 'standalone', '1800000000000-0b9ad0a4-7d1c-4f5e-9d3b-2f1f1c9f0a11')());
});

test('a share larger than the form could ever use is not stored and leaves the waiting ones alone', async () => {
  const caches = memoryCaches();
  const post = shareWorker(caches);
  const mine = openedId(await post('mine'));
  const response = await post('huge', { size: 256 * 1024 * 1024 + 1 });
  assert.equal(response.status, 303);
  assert.equal(openedId(response), '');
  assert.equal((await take(caches, 'standalone', mine))?.text, 'mine');
  assert.deepEqual(caches.waiting(), []);
});

test('the address names a share only in the form the service worker writes it', () => {
  const id = '1800000000000-0b9ad0a4-7d1c-4f5e-9d3b-2f1f1c9f0a11';
  assert.equal(sharedIdInHash(`#share=${id}`), id);
  for (const hash of ['', '#', '#share=', `#share=${id}/../meta`, '#share=meta', `#pw=${id}`]) assert.equal(sharedIdInHash(hash), '');
});

test('shared content is only put into the form, where it can be changed or removed before anything is sent', () => {
  const form = readFileSync(new URL('../src/components/tools/ShareForm.svelte', import.meta.url), 'utf8');
  const handler = /void takeSharedContent\(\)\.then\(\(shared\) => \{([\s\S]*?)\n    \}\);/.exec(form)?.[1] ?? '';
  assert.equal(handler.replace(/\s+/g, ' ').trim(), 'if (shared?.files.length) addFiles(shared.files); else if (shared) textInput = shared.text;');
  const addFiles = /function addFiles\([^)]*\) \{([\s\S]*?)\n  \}/.exec(form)?.[1] ?? '';
  assert.ok(addFiles.includes('files = arr'));
  assert.doesNotMatch(addFiles, /handleEncrypt|confirmUpload|fetch/);
});
