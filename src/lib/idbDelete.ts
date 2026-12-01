export type IdbDeleteResult = { ok: boolean; blocked: boolean; timedOut: boolean };

const unconfirmed = new Set<string>();

export function unconfirmedIdbDeletions(): string[] {
  return [...unconfirmed];
}

export function deleteIdbDatabase(name: string, timeoutMs = 2500): Promise<IdbDeleteResult> {
  if (typeof indexedDB === 'undefined') return Promise.resolve({ ok: true, blocked: false, timedOut: false });
  unconfirmed.add(name);
  return new Promise((resolve) => {
    let blocked = false;
    const finish = (ok: boolean, timedOut = false) => {
      clearTimeout(timer);
      resolve({ ok, blocked, timedOut });
    };
    const timer = setTimeout(() => finish(false, true), timeoutMs);
    try {
      const request = indexedDB.deleteDatabase(name);
      // A blocked request can still go through once the other connections close, so it waits for the timeout.
      request.onblocked = () => { blocked = true; };
      request.onerror = () => finish(false);
      request.onsuccess = () => {
        unconfirmed.delete(name);
        finish(true);
      };
    } catch {
      finish(false);
    }
  });
}
