import PartySocket from 'partysocket';
import { loadNotifyPref, saveNotifyPref } from './chatAttention';
import { getWipeEpoch, isWipeInProgress, wipedSince } from './appWipe';
import { roomSecret } from './roomAccess';

const TEXT_CACHE = 'push-text';
const TEXT_URL = '/push-text';
export const PUSH_ROOMS_CACHE = 'encrypt-push-rooms';
const ROOM_URL = '/push-room/';
const TAG_PREFIX = 'encrypt.click:chat-push-tag:';
const REVOKE_PREFIX = 'encrypt.click:chat-push-revoke:';
// A withdrawal the relay has not confirmed yet. An open chat sends it again when it joins.
const MUTE_PREFIX = 'encrypt.click:chat-push-mute:';
const RELAY_TIMEOUT_MS = 10_000;
const TAG_RE = /^[A-Za-z0-9_-]{22}$/;

export type PushSubscriptionInfo = { endpoint: string; keys: { p256dh: string; auth: string } | null };
export type PushRevocationInfo = { endpoint: string; tag: string };

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const padded = key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(key.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

async function storeText(title: string, body: string) {
  const cache = await caches.open(TEXT_CACHE);
  await cache.put(TEXT_URL, new Response(JSON.stringify({ title, body }), { headers: { 'Content-Type': 'application/json' } }));
}

export async function subscribeForPush(publicKey: string, title: string, body: string): Promise<PushSubscriptionInfo | null> {
  if (!pushSupported() || Notification.permission !== 'granted') return null;
  const epoch = getWipeEpoch();
  if (isWipeInProgress()) return null;
  try {
    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    const current = subscription?.options.applicationServerKey;
    if (subscription && current && !sameKey(new Uint8Array(current), keyBytes(publicKey))) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    if (wipedSince(epoch)) {
      await subscription.unsubscribe();
      return null;
    }
    await storeText(title, body).catch(() => {});
    const keys = subscription.toJSON().keys;
    return {
      endpoint: subscription.endpoint,
      keys: typeof keys?.p256dh === 'string' && typeof keys.auth === 'string' ? { p256dh: keys.p256dh, auth: keys.auth } : null,
    };
  } catch {
    return null;
  }
}

function sameKey(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function pushTagFor(roomId: string, storage: Storage = localStorage): string {
  const key = `${TAG_PREFIX}${roomId}`;
  try {
    const existing = storage.getItem(key);
    if (existing && TAG_RE.test(existing)) return existing;
  } catch {}
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const tag = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  try { storage.setItem(key, tag); } catch {}
  return tag;
}

export async function rememberPushRoom(tag: string, room: { roomId: string; label: string; kind: 'chat' }): Promise<void> {
  const epoch = getWipeEpoch();
  if (typeof caches === 'undefined' || isWipeInProgress()) return;
  const cache = await caches.open(PUSH_ROOMS_CACHE);
  if (wipedSince(epoch)) return;
  await cache.put(`${ROOM_URL}${tag}`, new Response(JSON.stringify(room), { headers: { 'Content-Type': 'application/json' } }));
}

export async function revokeAllPushSubscriptions(timeoutMs = 2500): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return true;
  const revoke = async () => {
    const registrations = await navigator.serviceWorker.getRegistrations();
    const results = await Promise.all(registrations.map(async (registration) => {
      const subscription = await registration.pushManager?.getSubscription();
      if (!subscription) return true;
      // A parallel call may have removed it first, which makes this one report false.
      return (await subscription.unsubscribe()) || !(await registration.pushManager.getSubscription());
    }));
    return results.every(Boolean);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
  try {
    return await Promise.race([revoke(), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function forgetPushRooms(): Promise<boolean> {
  const revoked = revokeAllPushSubscriptions();
  if (typeof caches !== 'undefined') await caches.delete(PUSH_ROOMS_CACHE);
  return revoked;
}

export function storePushRevocationInfo(roomId: string, info: PushRevocationInfo, storage: Storage = localStorage): void {
  writeRevocation(`${REVOKE_PREFIX}${roomId}`, info, storage);
}

function writeRevocation(key: string, info: PushRevocationInfo, storage: Storage): void {
  if (isWipeInProgress(storage)) return;
  try {
    storage.setItem(key, JSON.stringify({ endpoint: info.endpoint, tag: info.tag }));
  } catch {}
}

export function loadPushRevocationInfo(roomId: string, storage: Storage = localStorage): PushRevocationInfo | null {
  return readRevocation(`${REVOKE_PREFIX}${roomId}`, storage);
}

function readRevocation(key: string, storage: Storage): PushRevocationInfo | null {
  try {
    const { endpoint, tag } = JSON.parse(storage.getItem(key) ?? 'null') ?? {};
    return typeof endpoint === 'string' && endpoint.startsWith('https://') && typeof tag === 'string' && TAG_RE.test(tag) ? { endpoint, tag } : null;
  } catch {
    return null;
  }
}

async function dropCachedRoom(roomId: string): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(PUSH_ROOMS_CACHE);
    let others = false;
    for (const request of await cache.keys()) {
      const stored = (await (await cache.match(request))?.json().catch(() => null)) as { roomId?: unknown } | null | undefined;
      if (stored?.roomId === roomId) await cache.delete(request);
      else others = true;
    }
    return others;
  } catch {
    return true;
  }
}

function otherNotifyRooms(storage: Storage): boolean {
  try {
    return Array.from({ length: storage.length }, (_, i) => storage.key(i))
      .some((key) => key?.startsWith(TAG_PREFIX) && loadNotifyPref(storage, key.slice(TAG_PREFIX.length)));
  } catch {
    return true;
  }
}

/**
 * Forgets one room's wake capability. All rooms share one browser subscription, so it is dropped only when no other room
 * uses it. Otherwise `unsubscribed` is false and the relay still holds `info` until `withdrawPush` tells it or the
 * subscription dies. A notify preference that is off does not prove the relay let go, so `info` is null only without a record.
 */
export async function forgetPushSubscriptionForRoom(
  roomId: string,
  storage: Storage = localStorage,
): Promise<{ info: PushRevocationInfo | null; unsubscribed: boolean }> {
  const muteKey = `${MUTE_PREFIX}${roomId}`;
  const info = loadPushRevocationInfo(roomId, storage) ?? readRevocation(muteKey, storage);
  if (info) writeRevocation(muteKey, info, storage);
  const pending = readRevocation(muteKey, storage);
  const kept = !info || (pending?.tag === info.tag && pending.endpoint === info.endpoint);
  saveNotifyPref(storage, roomId, false);
  try {
    storage.removeItem(`${TAG_PREFIX}${roomId}`);
    if (kept) storage.removeItem(`${REVOKE_PREFIX}${roomId}`);
    // A mute without an endpoint was made before anything was registered, so nothing depends on it.
    if (!info) storage.removeItem(muteKey);
  } catch {}
  const cached = await dropCachedRoom(roomId);
  const unsubscribed = !cached && !otherNotifyRooms(storage) && (await revokeAllPushSubscriptions());
  return { info, unsubscribed };
}

/**
 * Tells the relay to drop what `forgetPushSubscriptionForRoom` returned, with every password the room may have. Resolves with
 * true once the relay confirms. Until then the withdrawal stays on record, so opening the room again finishes it.
 */
export async function withdrawPush(roomId: string, info: PushRevocationInfo, passwords: Iterable<string>, storage: Storage = localStorage): Promise<boolean> {
  const told = await Promise.all([...new Set(passwords)].map((password) => withdrawAtRelay(roomId, password, info).catch(() => false)));
  if (!told.includes(true)) return false;
  dropWithdrawal(roomId, info, storage);
  return true;
}

/** Drops the records of a registration the relay no longer holds. One made since then has another tag and stays. */
export function dropWithdrawal(roomId: string, info: Pick<PushRevocationInfo, 'tag'>, storage: Storage = localStorage): void {
  for (const key of [`${MUTE_PREFIX}${roomId}`, `${REVOKE_PREFIX}${roomId}`]) {
    try {
      if (readRevocation(key, storage)?.tag === info.tag) storage.removeItem(key);
    } catch {}
  }
}

// Proves the room password without joining, so members see nobody come or go and a locked room does not refuse it.
async function withdrawAtRelay(roomId: string, password: string, info: PushRevocationInfo): Promise<boolean> {
  const epoch = getWipeEpoch();
  const { token, channel } = await roomSecret(password, roomId, 'chat');
  if (wipedSince(epoch)) return false;
  return new Promise((resolve) => {
    const socket = new PartySocket({ host: location.host, party: 'main', room: channel, maxRetries: 2, connectionTimeout: 5000 });
    const finish = (gone: boolean) => {
      clearTimeout(timer);
      socket.close();
      resolve(gone);
    };
    const timer = setTimeout(() => finish(false), RELAY_TIMEOUT_MS);
    socket.addEventListener('message', (event: MessageEvent) => {
      let data: { type?: string; config?: unknown; tag?: string };
      try {
        data = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (data.type === 'init') {
        // A room without a stored config is not the one this device registered in, so the password was a wrong one.
        if (!data.config) return finish(false);
        socket.send(JSON.stringify({ type: 'push-unsubscribe', token, endpoint: info.endpoint, tag: info.tag }));
      } else if (data.type === 'push-unsubscribed' && data.tag === info.tag) {
        finish(true);
      } else if (data.type === 'error') {
        finish(false);
      }
    });
  });
}

export async function forgetPushRoom(tag: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const cache = await caches.open(PUSH_ROOMS_CACHE);
  await cache.delete(`${ROOM_URL}${tag}`);
}
