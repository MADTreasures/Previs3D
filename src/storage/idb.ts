/**
 * Lokaler Browser-Speicher (IndexedDB) für Asset-Dateien und den automatisch
 * gesicherten Projektstand. Asset-Dateien werden als Binärdaten abgelegt – nie als
 * temporäre Browser-URLs –, damit sie nach einem Neustart wieder verfügbar sind.
 */

export interface AssetFileStore {
  put(assetId: string, path: string, data: Blob): Promise<void>;
  get(assetId: string, path: string): Promise<Blob | null>;
  deleteAsset(assetId: string): Promise<void>;
  listAssetIds(): Promise<string[]>;
}

export interface KeyValueStore {
  getValue<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

const DB_NAME = 'previs-studio';
const DB_VERSION = 1;
const FILES = 'assetFiles';
const KV = 'kv';

interface FileEntry {
  key: string;
  assetId: string;
  path: string;
  blob: Blob;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB-Fehler'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB-Transaktion abgebrochen'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB-Fehler'));
  });
}

export class IdbStorage implements AssetFileStore, KeyValueStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(FILES)) {
            const store = db.createObjectStore(FILES, { keyPath: 'key' });
            store.createIndex('assetId', 'assetId', { unique: false });
          }
          if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB konnte nicht geöffnet werden'));
        req.onblocked = () => reject(new Error('IndexedDB ist durch ein anderes Fenster blockiert'));
      });
    }
    return this.dbPromise;
  }

  async put(assetId: string, path: string, data: Blob): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(FILES, 'readwrite');
    const entry: FileEntry = { key: `${assetId}/${path}`, assetId, path, blob: data };
    tx.objectStore(FILES).put(entry);
    await done(tx);
  }

  async get(assetId: string, path: string): Promise<Blob | null> {
    const db = await this.open();
    const entry = (await request(db.transaction(FILES).objectStore(FILES).get(`${assetId}/${path}`))) as FileEntry | undefined;
    return entry?.blob ?? null;
  }

  async deleteAsset(assetId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(FILES, 'readwrite');
    const index = tx.objectStore(FILES).index('assetId');
    const keys = await request(index.getAllKeys(IDBKeyRange.only(assetId)));
    for (const key of keys) tx.objectStore(FILES).delete(key);
    await done(tx);
  }

  async listAssetIds(): Promise<string[]> {
    const db = await this.open();
    const index = db.transaction(FILES).objectStore(FILES).index('assetId');
    const ids = new Set<string>();
    await new Promise<void>((resolve, reject) => {
      const req = index.openKeyCursor(null, 'nextunique');
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        ids.add(String(cursor.key));
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    return [...ids];
  }

  async getValue<T>(key: string): Promise<T | null> {
    const db = await this.open();
    const value = await request(db.transaction(KV).objectStore(KV).get(key));
    return (value as T | undefined) ?? null;
  }

  async set(key: string, value: unknown): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(KV, 'readwrite');
    tx.objectStore(KV).put(value, key);
    await done(tx);
  }

  async delete(key: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(KV, 'readwrite');
    tx.objectStore(KV).delete(key);
    await done(tx);
  }
}

/** Ersatzspeicher im Arbeitsspeicher, falls IndexedDB nicht verfügbar ist (z. B. privater Modus). */
export class MemoryStorage implements AssetFileStore {
  private readonly files = new Map<string, { assetId: string; blob: Blob }>();
  private readonly values = new Map<string, unknown>();

  async put(assetId: string, path: string, data: Blob): Promise<void> {
    this.files.set(`${assetId}/${path}`, { assetId, blob: data });
  }
  async get(assetId: string, path: string): Promise<Blob | null> {
    return this.files.get(`${assetId}/${path}`)?.blob ?? null;
  }
  async deleteAsset(assetId: string): Promise<void> {
    for (const [key, entry] of this.files) if (entry.assetId === assetId) this.files.delete(key);
  }
  async listAssetIds(): Promise<string[]> {
    return [...new Set([...this.files.values()].map((f) => f.assetId))];
  }
  async getValue<T>(key: string): Promise<T | null> {
    return (this.values.get(key) as T | undefined) ?? null;
  }
  async set(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}

export type AppStorage = (IdbStorage | MemoryStorage) & { persistent: boolean };

let instance: AppStorage | null = null;

/** Liefert den lokalen Speicher; fällt auf den Arbeitsspeicher zurück, wenn IndexedDB fehlt. */
export async function getStorage(): Promise<AppStorage> {
  if (instance) return instance;
  try {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB nicht verfügbar');
    const idb = new IdbStorage();
    await idb.listAssetIds();
    instance = Object.assign(idb, { persistent: true });
  } catch {
    instance = Object.assign(new MemoryStorage(), { persistent: false });
  }
  return instance;
}
