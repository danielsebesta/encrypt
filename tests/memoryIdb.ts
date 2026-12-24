/** An IndexedDB that holds one store in memory. */
export function installMemoryIdb() {
  const data = new Map<string, unknown>();
  const request = <T>(value: T) => {
    const req: { result?: T; onsuccess?: () => void } = {};
    queueMicrotask(() => { req.result = value; req.onsuccess?.(); });
    return req;
  };
  const store = {
    get: (key: string) => request(data.get(key)),
    put: (value: unknown, key: string) => { data.set(key, value); return request(value); },
    delete: (key: string) => { data.delete(key); return request(undefined); },
  };
  const db = { transaction: () => ({ objectStore: () => store }), close() {}, createObjectStore: () => store };
  Object.defineProperty(globalThis, 'indexedDB', {
    value: { open: () => request(db), deleteDatabase: () => { data.clear(); return request(undefined); } },
    configurable: true,
  });
}
