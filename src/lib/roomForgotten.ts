export const IDENTITY_DB = 'encrypt.click:chat-identity';
export const IDENTITY_STORE = 'rooms';

/**
 * Removes the identity of one room and leaves no empty database behind where there was none. Kept apart from `chatIdentity`,
 * which would bring signing and names to every page that only lists rooms.
 */
export async function forgetRoomIdentity(room: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await new Promise<IDBDatabase | null>((resolve, reject) => {
    const request = indexedDB.open(IDENTITY_DB, 1);
    let missing = false;
    request.onupgradeneeded = () => {
      missing = true;
      request.transaction!.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => (missing ? resolve(null) : reject(request.error));
    request.onblocked = () => reject(new Error('blocked'));
  });
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const request = db.transaction(IDENTITY_STORE, 'readwrite').objectStore(IDENTITY_STORE).delete(room);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}
