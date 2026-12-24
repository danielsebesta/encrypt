const SHELL_CACHE = 'encrypt-shell-v2';
const PUSH_ROOMS = 'encrypt-push-rooms';
const SHELL_MAX_ENTRIES = 160;
const SHARE_INBOX = 'share-target-inbox';
const MAX_SHARED_FILES = 100;
const MAX_WAITING_SHARES = 5;
const MAX_SHARE_BYTES = 256 * 1024 * 1024;
const SHARE_MAX_AGE_MS = 10 * 60 * 1000;
const NETWORK_WAIT_MS = 4000;
const CLIENT_WAIT_MS = 50;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.add('/app').catch(() => undefined)),
  );
  self.skipWaiting();
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('encrypt-') && key !== SHELL_CACHE && key !== PUSH_ROOMS).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener('push', event => {
  event.waitUntil(showPush(event.data));
});

const ROOM_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TAG_RE = /^[A-Za-z0-9_-]{16,43}$/;

// A push carries at most this device's own random room tag. The text was left here by the page, in the language the user chose,
// and the tag maps back to a room only through what this device stored when notifications were turned on.
async function showPush(data) {
  let text = { title: 'encrypt.click', body: 'New message' };
  let erased = false;
  try {
    const hit = await (await caches.open('push-text')).match('/push-text');
    if (hit) text = await hit.json();
    else erased = (await (await caches.open(PUSH_ROOMS)).keys()).length === 0;
  } catch {}
  let room = null;
  let tag = '';
  try {
    const parsed = data ? data.json() : null;
    if (parsed && typeof parsed.t === 'string' && TAG_RE.test(parsed.t)) {
      tag = parsed.t;
      const hit = await (await caches.open(PUSH_ROOMS)).match(`/push-room/${tag}`);
      const stored = hit ? await hit.json() : null;
      if (stored && typeof stored.roomId === 'string' && ROOM_RE.test(stored.roomId)) room = stored;
    }
  } catch {}
  const title = room && typeof room.label === 'string' && room.label.trim() ? room.label.trim().slice(0, 80) : String(text.title);
  await self.registration.showNotification(title, {
    body: String(text.body),
    tag: room ? `encrypt-room-${tag}` : 'encrypt-click-push',
    icon: '/web-app-manifest-192x192.png',
    data: room ? { roomId: room.roomId, kind: 'chat' } : null,
  });
  // Nothing this device stored for notifications is left, so the subscription outlived a wipe.
  if (erased) {
    try {
      await (await self.registration.pushManager.getSubscription())?.unsubscribe();
    } catch {}
  }
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const data = event.notification.data;
  const roomId = data && typeof data.roomId === 'string' && ROOM_RE.test(data.roomId) ? data.roomId : '';
  const url = roomId ? `/app/?room=${encodeURIComponent(roomId)}&kind=chat` : '/app';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async list => {
    const open = list.find(client => new URL(client.url).pathname.startsWith('/app'));
    if (!open) return self.clients.openWindow(url);
    if (roomId) open.postMessage({ type: 'encrypt-open-room', roomId, kind: 'chat' });
    return open.focus();
  }));
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === 'POST') {
    if (url.pathname === '/share-target') event.respondWith(fromOtherSite(request) ? openShareForm() : receiveShare(request, event.resultingClientId));
    return;
  }
  if (request.method !== 'GET' || request.cache === 'no-store' || request.headers.has('range')) return;
  if (request.mode === 'navigate') {
    if (url.pathname === '/app' || url.pathname === '/app/') {
      event.respondWith(appShell(request));
    } else {
      event.respondWith(navigateWithAppFallback(request));
    }
  } else if (!url.search && (url.pathname.startsWith('/_astro/') || url.pathname.startsWith('/fonts/'))) {
    event.respondWith(immutableAsset(request));
  }
});

async function trim(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - SHELL_MAX_ENTRIES)).map(key => cache.delete(key)));
}

async function immutableAsset(request) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
    await trim(cache);
  }
  return response;
}

async function cachedAppShell() {
  const cache = await caches.open(SHELL_CACHE);
  return cache.match(new URL('/app', self.location.origin).href);
}

async function appShell(request) {
  const cache = await caches.open(SHELL_CACHE);
  const key = new URL('/app', self.location.origin).href;
  const cached = await cache.match(key);
  const controller = new AbortController();
  const timer = cached ? setTimeout(() => controller.abort(), NETWORK_WAIT_MS) : 0;
  try {
    const response = await fetch(request, { signal: controller.signal });
    clearTimeout(timer);
    if (response.ok && !response.redirected && response.type === 'basic') await cache.put(key, response.clone());
    return response;
  } catch (error) {
    clearTimeout(timer);
    if (cached) return cached;
    throw error;
  }
}

async function navigateWithAppFallback(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cached = await cachedAppShell();
    if (cached) return cached;
    throw error;
  }
}

function openShareForm(id) {
  return Response.redirect(new URL(`/app?tab=files${id ? `#share=${id}` : ''}`, self.location.origin).href, 303);
}

// A share sheet launch has no website behind it: the referrer is empty or an app and Origin is missing or "null".
// A site can hide itself the same way. So only the page this very request opens learns the id of a share,
// takeSharedContent hands it over in the installed app's window alone, and a share such a window waits to show is never
// removed to make room for another.
function fromOtherSite(request) {
  if (request.mode !== 'navigate' || request.destination !== 'document') return true;
  return [request.referrer, request.headers.get('origin')].some(source =>
    /^https?:/i.test(source || '') && new URL(source).origin !== self.location.origin);
}

// Which page each share is opened in. Forgotten when the worker stops, then only the age of a share counts.
const openedIn = new Map();

async function receiveShare(request, clientId) {
  const id = `${Date.now()}-${crypto.randomUUID()}`;
  try {
    const form = await request.formData();
    const field = name => {
      const value = form.get(name);
      return typeof value === 'string' ? value : '';
    };
    const files = form.getAll('files').filter(file => typeof file !== 'string').slice(0, MAX_SHARED_FILES);
    const meta = JSON.stringify({
      at: Date.now(), title: field('title'), text: field('text'), url: field('url'),
      files: files.map(file => ({ name: file.name, type: file.type })),
    });
    if (files.reduce((sum, file) => sum + file.size, meta.length) > MAX_SHARE_BYTES) return openShareForm();
    const inbox = await caches.open(SHARE_INBOX);
    await clearShares(inbox);
    if (clientId) openedIn.set(id, clientId);
    await Promise.all(files.map((file, index) => inbox.put(`/share-target/${id}/file/${index}`, new Response(file))));
    await inbox.put(`/share-target/${id}/meta`, new Response(meta, { headers: { 'Content-Type': 'application/json' } }));
  } catch {
    await caches.open(SHARE_INBOX).then(inbox => clearShares(inbox, id)).catch(() => {});
    return openShareForm();
  }
  return openShareForm(id);
}

// Held by the app windows that were opened for a share and have not shown it yet, see holdShare in shareTarget.ts.
async function heldShares() {
  try {
    return new Set((await self.navigator.locks.query()).held.map(lock => lock.name));
  } catch {
    return new Set();
  }
}

// A page that is still loading has not taken its lock yet, and get() does not settle before it has loaded.
async function pageGone(id) {
  if (!openedIn.has(id)) return false;
  try {
    return await Promise.race([
      self.clients.get(openedIn.get(id)).then(client => !client),
      new Promise(resolve => setTimeout(resolve, CLIENT_WAIT_MS, false)),
    ]);
  } catch {
    return false;
  }
}

// Ids start with the time of the share, so the newest ones sort last. Those whose page was closed or left go first.
async function clearShares(inbox, failed) {
  const keys = await inbox.keys();
  const idOf = key => new URL(key.url).pathname.split('/')[2];
  const fresh = [...new Set(keys.map(idOf))].filter(id => id !== failed && Date.now() - parseInt(id, 10) <= SHARE_MAX_AGE_MS).sort();
  const held = await heldShares();
  const awaited = id => held.has(`/share-target/${id}`);
  let others = fresh.filter(id => !awaited(id));
  if (others.length >= MAX_WAITING_SHARES) {
    const gone = await Promise.all(others.map(pageGone));
    others = [...others.filter((_, i) => gone[i]), ...others.filter((_, i) => !gone[i])];
  }
  const kept = new Set([...fresh.filter(awaited), ...others.slice(1 - MAX_WAITING_SHARES)]);
  await Promise.all(keys.filter(key => !kept.has(idOf(key))).map(key => {
    openedIn.delete(idOf(key));
    return inbox.delete(key);
  }));
}

// Only the /app shell and hashed build assets are cached, so the app opens offline. API, upload and room traffic always uses the network.
