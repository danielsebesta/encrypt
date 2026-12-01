import { loadNotifyPref, saveNotifyPref } from './chatAttention';
import { getWipeEpoch, isWipeInProgress, wipedSince } from './appWipe';

const TEXT_CACHE = 'push-text';
const TEXT_URL = '/push-text';
export const PUSH_ROOMS_CACHE = 'encrypt-push-rooms';
const ROOM_URL = '/push-room/';
const TAG_PREFIX = 'encrypt.click:chat-push-tag:';
const REVOKE_PREFIX = 'encrypt.click:chat-push-revoke:';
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
  if (isWipeInProgress(storage)) return;
  try {
    storage.setItem(`${REVOKE_PREFIX}${roomId}`, JSON.stringify({ endpoint: info.endpoint, tag: info.tag }));
  } catch {}
}

export function loadPushRevocationInfo(roomId: string, storage: Storage = localStorage): PushRevocationInfo | null {
  try {
    const { endpoint, tag } = JSON.parse(storage.getItem(`${REVOKE_PREFIX}${roomId}`) ?? 'null') ?? {};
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
 * uses it. Otherwise `unsubscribed` is false and the relay still holds `info` until it is told or the subscription dies.
 */
export async function forgetPushSubscriptionForRoom(
  roomId: string,
  storage: Storage = localStorage,
): Promise<{ info: PushRevocationInfo | null; unsubscribed: boolean }> {
  const info = loadPushRevocationInfo(roomId, storage);
  saveNotifyPref(storage, roomId, false);
  try {
    storage.removeItem(`${TAG_PREFIX}${roomId}`);
    storage.removeItem(`${REVOKE_PREFIX}${roomId}`);
  } catch {}
  const cached = await dropCachedRoom(roomId);
  const unsubscribed = !cached && !otherNotifyRooms(storage) && (await revokeAllPushSubscriptions());
  return { info, unsubscribed };
}

export async function forgetPushRoom(tag: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const cache = await caches.open(PUSH_ROOMS_CACHE);
  await cache.delete(`${ROOM_URL}${tag}`);
}
