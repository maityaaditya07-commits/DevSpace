// A minimal promise wrapper over one IndexedDB key-value store. Values are stored by structured clone.
// Transactions run in the order they are created, so writes to the same key land in call order.
const DB = "devspace";
const STORE = "kv";
let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB is not available in this browser."));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error("Could not open IndexedDB."));
  }).catch((error: unknown) => {
    opening = null; // allow a later retry
    throw error;
  });
  return opening;
}

async function tx<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => () => T): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const result = work(t.objectStore(STORE));
    t.oncomplete = () => resolve(result());
    t.onerror = t.onabort = () => reject(t.error ?? new Error("IndexedDB transaction failed."));
  });
}

const range = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}￿`);

export const idbGet = <T>(key: string) =>
  tx("readonly", (s) => {
    const req = s.get(key);
    return () => req.result as T | undefined;
  });

/** Every [key, value] pair whose key starts with the prefix. */
export const idbEntries = <T>(prefix: string) =>
  tx("readonly", (s) => {
    const keys = s.getAllKeys(range(prefix));
    const values = s.getAll(range(prefix));
    return () => keys.result.map((k, i) => [String(k), values.result[i] as T] as const);
  });

export const idbPut = (key: string, value: unknown) =>
  tx("readwrite", (s) => {
    s.put(value, key);
    return () => undefined;
  });

export const idbDelete = (key: string) =>
  tx("readwrite", (s) => {
    s.delete(key);
    return () => undefined;
  });

export const idbDeletePrefix = (prefix: string) =>
  tx("readwrite", (s) => {
    s.delete(range(prefix));
    return () => undefined;
  });
