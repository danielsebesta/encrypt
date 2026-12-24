export const SHARE_INBOX = 'share-target-inbox';
const SHARE_PATH = '/share-target/';
export const SHARE_MAX_AGE_MS = 10 * 60 * 1000;
export const SHARE_MAX_FILES = 100;

export interface SharedMeta {
  at: number;
  title: string;
  text: string;
  url: string;
  files: { name: string; type: string }[];
}

export interface SharedContent {
  text: string;
  files: File[];
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export function safeFileName(name: string, index: number): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return base && base !== '.' && base !== '..' ? base.slice(0, 255) : `shared-${index + 1}`;
}

export function parseSharedMeta(value: unknown, now = Date.now()): SharedMeta | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const at = Number(record.at);
  if (!Number.isFinite(at) || at > now + 60_000 || now - at > SHARE_MAX_AGE_MS) return null;
  const files = Array.isArray(record.files)
    ? record.files.slice(0, SHARE_MAX_FILES).map((file, index) => {
        const entry = (file && typeof file === 'object' ? file : {}) as Record<string, unknown>;
        return { name: safeFileName(str(entry.name), index), type: str(entry.type) };
      })
    : [];
  return { at, title: str(record.title), text: str(record.text), url: str(record.url), files };
}

export function composeSharedText(meta: Pick<SharedMeta, 'title' | 'text' | 'url'>): string {
  const parts = [meta.title, meta.text, meta.url].map((part) => part.trim()).filter(Boolean);
  return parts
    .filter((part, i) => !parts.some((other, j) => j !== i && other.includes(part) && (other.length > part.length || j < i)))
    .join('\n');
}

const APP_WINDOW = ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].map((mode) => `(display-mode: ${mode})`).join(', ');

// Only the installed app can receive a share, so anything that opens in a browser tab was sent by a website.
function inAppWindow(): boolean {
  return typeof matchMedia === 'function' && matchMedia(APP_WINDOW).matches;
}

export function sharedIdInHash(hash: string): string {
  return /^#share=(\d{13}-[0-9a-f-]{36})$/.exec(hash)?.[1] ?? '';
}

// Read when the page loads, because the app rewrites its address and may show the form only after it is unlocked.
const openedWith = typeof location === 'undefined' ? '' : sharedIdInHash(location.hash);

/** While this page still waits to show its share, the lock tells the service worker not to make room by removing it. */
export function holdShare(id: string): () => void {
  let release = () => {};
  if (!id || !inAppWindow() || !navigator.locks) return release;
  const done = new Promise<void>((resolve) => { release = resolve; });
  void navigator.locks.request(`${SHARE_PATH}${id}`, () => done).catch(() => {});
  return release;
}

const releaseShare = holdShare(openedWith);

/** Hands over only the share this page was opened for. One left behind elsewhere is never shown, only removed once it is old. */
export async function takeSharedContent(id = openedWith): Promise<SharedContent | null> {
  let inbox: Cache;
  try {
    if (typeof caches === 'undefined' || !(await caches.has(SHARE_INBOX))) return null;
    inbox = await caches.open(SHARE_INBOX);
  } catch {
    return null;
  }
  try {
    if (!id || !inAppWindow()) return null;
    const stored = await inbox.match(`${SHARE_PATH}${id}/meta`);
    const meta = parseSharedMeta(stored ? await stored.json() : null);
    if (!meta) return null;
    const files: File[] = [];
    for (const [index, entry] of meta.files.entries()) {
      const body = await inbox.match(`${SHARE_PATH}${id}/file/${index}`);
      if (body) files.push(new File([await body.blob()], entry.name, { type: entry.type, lastModified: meta.at }));
    }
    const text = composeSharedText(meta);
    return files.length > 0 || text ? { text, files } : null;
  } catch {
    return null;
  } finally {
    await dropShares(inbox, id).catch(() => {});
    if (id === openedWith) releaseShare();
  }
}

async function dropShares(inbox: Cache, taken: string): Promise<void> {
  const done = (await inbox.keys()).filter((key) => {
    const id = new URL(key.url).pathname.split('/')[2];
    return id === taken || !(Date.now() - parseInt(id, 10) <= SHARE_MAX_AGE_MS);
  });
  await Promise.all(done.map((key) => inbox.delete(key)));
}
